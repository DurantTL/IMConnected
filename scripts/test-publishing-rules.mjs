#!/usr/bin/env node
// Publishing rules (issue #304), against the BUILT server: (1) the second-person rule as a table of cases, (2) with nothing
// saved every page and answer is what the release before sends, (3) who may change the rules, conflicts, too few publishers,
// (4) "a second person" through every path that changes or publishes a draft, (5) each "required" rule through single, bulk,
// scheduled, Studio, live and bulk-edit publishing, (6) ask before publishing, (7) a rule changed by another process while a
// publish is under way, (8) screens without JavaScript at 360px and in a browser, (9) a damaged row and the release before.
// Throwaway DATA_DIR, synthetic data only, no network, no email.
//   npm run build
//   node scripts/test-publishing-rules.mjs        # from the repo root; PORT (default 32310, also PORT+1)
// BASE_REF (default bd3c30f, the last commit before the rules) is the release compared with; BASE_ROOT uses an already built checkout.
// Browser parts need playwright (PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1); SHOTS=<folder> saves screenshots.
import { withoutSearchDetails } from './without-search-details.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase } from '../src/lib/db/db-core.mjs';
import { needsAnotherPerson, readRulesRow, RULE_KEYS } from '../src/lib/publishing-rules.ts';
import { withoutEntranceScript } from './without-entrance-script.mjs';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 32310), OLD_PORT = PORT + 1;
const BASE = `http://localhost:${PORT}`, OLD = `http://localhost:${OLD_PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-pubrules-'));
const dataDir = path.join(scratch, 'data'), oldDir = path.join(scratch, 'data-old'), hold = path.join(scratch, 'hold');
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
const diff = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return `${JSON.stringify(a.slice(Math.max(0, i - 150), i + 150))} | ${JSON.stringify(b.slice(Math.max(0, i - 150), i + 150))}`; };

async function start(root, port, dir, extra = {}) {
  await stop(port);
  const s = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-pubrules-' + 's'.repeat(40), RESEND_API_KEY: '', EMAIL_API_URL: '', PUBLISH_TOKEN: PUBLISH, AGENT_API_TOKEN: AGENT, TURNSTILE_SECRET_KEY: '', DISCORD_WEBHOOK_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', NODE_OPTIONS: '--require ' + path.join(ROOT, 'scripts/test-dns-preload.cjs'), NO_PROXY: 'localhost,127.0.0.1', ...extra },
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

// ---------- synthetic people and drafts ----------
const P = {};
const token = (key) => (P[key]?.token ?? randomBytes(32).toString('base64url'));
function person(key, role = 'editor', access = 'full') {
  const now = Date.parse('2026-11-01T12:00:00Z'), t = token(key), later = Date.now();
  const id = Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)", `${key}@e2e-mail.com`, `Synthetic ${key}`, role, access, now, now, now).lastInsertRowid);
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', createHash('sha256').update(t).digest('hex'), id, later, later, later + 10 * 86_400_000, later);
  P[key] = { id, token: t };
}
async function req(who, method, url, fields, { base = BASE, headers = {}, json, form } = {}) {
  const h = { ...headers, ...(who ? { Cookie: `__Host-imc_session=${P[who].token}` } : {}) };
  if (method !== 'GET') h.Origin = BASE;
  let body = form;
  if (json) { body = JSON.stringify(json); h['Content-Type'] = 'application/json'; delete h.Origin; }
  else if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(base + url, { method, headers: h, body, redirect: 'manual' });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch { /* a page */ }
  return { status: res.status, text, data, loc: res.headers.get('location') ?? '' };
}
const get = (url, who, o) => req(who, 'GET', url, undefined, o);
const post = (url, fields, who = 'admin', o) => req(who, 'POST', url, fields, o);
const agent = (url, json) => req(null, 'POST', url, undefined, { headers: { Authorization: `Bearer ${AGENT}` }, json });
const studio = (title, extra = {}) => req(null, 'POST', '/api/publish', undefined, { headers: { Authorization: `Bearer ${PUBLISH}` }, json: { newsletter: { name: 'Synthetic Issue', issueDate: '2027-02-22' }, stories: [{ ref: 'a', title, section: 'news', area: 'churches', author: 'Studio Author', body: 'A made-up body.', photos: [], ...extra }] } });

const IMG = fs.readFileSync(path.join(process.cwd(), 'scripts/fixtures/synthetic-photo.webp'));
const BODY = 'Synthetic body about the lantern supper in a made-up town. '.repeat(5);
const AUDIO = JSON.stringify([{ type: 'text', id: 'p1', text: BODY }, { type: 'audio', id: 'a1', url: 'https://audio.example.org/talk.mp3', label: 'A made-up talk', transcript: '' }]);
let seq = 0;
/** A draft as stored. Source 'form' or 'agent' has no person as its author; 'editor' with `by` is theirs. */
function draft({ by = null, source = by ? 'editor' : 'form', title = `Synthetic draft ${++seq}`, dek = 'A synthetic summary.', blocks = null, announcement = null, state = source === 'editor' ? 'draft' : 'submitted' } = {}) {
  const now = Date.parse('2026-12-01T12:00:00Z') + seq;
  return Number(run("INSERT INTO drafts (status, source, title, dek, section, area, author, date, body, story_blocks, announcement, review_state, created_by, updated_by, created_at, updated_at) VALUES ('new', ?, ?, ?, 'news', 'churches', 'Pat Example', '2026-12-01', ?, ?, ?, ?, ?, ?, ?, ?)",
    source, title, dek, BODY, blocks ?? '[]', announcement, state, by ? P[by].id : null, by ? P[by].id : null, now, now).lastInsertRowid);
}
const row = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const act = (who, id, action, fields = {}, o) => post(`/api/admin/drafts/${id}/${action}`, { version: String(row(id).updated_at), page_user: String(P[who].id), ...fields }, who, o);
/** Publish as the Review screen or a confirmed screen does. */
const publish = (who, id, extra = {}) => act(who, id, 'publish', { confirmed: '1', ...extra });
const code = (r) => /[?&]e=([a-z_]+)/.exec(r.loc)?.[1] ?? /[?&]n=([a-z_]+)/.exec(r.loc)?.[1] ?? `${r.status}`;
const editFields = (id, extra = {}) => { const d = row(id); return { title: d.title, dek: d.dek, section: d.section, area: d.area, author: d.author, date: d.date, body: d.body, ...extra }; };
const edit = (who, id, extra = { dek: 'Changed by hand.' }) => act(who, id, 'save', editFields(id, extra), { headers: { Accept: 'text/html' } });
async function upload(who, id, alt = '') {
  const form = new FormData();
  form.set('version', String(row(id).updated_at)); form.set('page_user', String(P[who].id)); form.set('op', 'upload');
  form.append('photos', new Blob([IMG], { type: 'image/webp' }), 'made-up.webp');
  const r = await req(who, 'POST', `/api/admin/drafts/${id}/photos`, undefined, { form });
  check('(the photo was added)', one('SELECT COUNT(*) n FROM draft_photos WHERE draft_id = ?', id).n > 0, `${r.status} ${r.loc}`);
  if (alt) run('UPDATE draft_photos SET alt = ? WHERE draft_id = ?', alt, id);
  return r;
}
const published = (id) => row(id).status === 'published';

const version = () => one('SELECT version FROM publishing_rules WHERE id = 1')?.version ?? 0;
const saveRules = (on, { who = 'admin', ver = version(), pageUser, extra = {} } = {}) =>
  post('/admin/publishing-rules', [['version', String(ver)], ['page_user', String(pageUser ?? P[who].id)], ...on.map((k) => ['on', k]), ...Object.entries(extra)], who);
async function rules(...on) {
  const r = await saveRules(on);
  check(`rules saved: ${on.join(',') || 'none'}`, r.status === 303 && /n=(saved|unchanged)$/.test(r.loc), `${r.status} ${r.loc} ${/role="alert"[^>]*>([^<]*)/.exec(r.text)?.[1] ?? ''}`);
}

function seed() {
  person('admin', 'admin'); person('admin2', 'admin'); person('e1'); person('e2'); person('writer', 'editor', 'contributor');
  person('modern', 'admin');
  run('UPDATE users SET new_dashboard = 1 WHERE id = ?', P.modern.id);
}

// ---------- 1. the rule, as a table ----------
function table() {
  section('the second-person rule as a table');
  // publisher is 1. [what, authors, approvers, approval matches the version, refused]
  for (const [what, authors, approvers, current, refused] of [
    ['a form, agent or Studio draft nobody changed (no person is its author)', [], [], false, false],
    ['the publisher alone changed it, never approved', [1], [], false, true],
    ['the publisher alone, approved only by themselves', [1], [1], true, true],
    ['the publisher alone, approved by another as it is now', [1], [2], true, false],
    ['the publisher alone, approved by another, changed since', [1], [], false, true],
    ['the publisher alone, another’s approval of an earlier version', [1], [2], false, true],
    ['the publisher alone, approved by themselves and another', [1], [1, 2], true, false],
    ['another alone changed it', [2], [], false, false],
    ['both changed it', [1, 2], [], false, false],
    ['two others changed it', [2, 3], [], false, false],
    ['approved flag without any recorded approver', [1], [], true, true],
  ]) check(what, needsAnotherPerson(1, authors, approvers, current) === refused);
  check('a stored row: only true turns a rule on', JSON.stringify(readRulesRow('{"ask":true,"summary":"yes","later":true}')) === JSON.stringify(Object.fromEntries(RULE_KEYS.map((k) => [k, k === 'ask']))));
  check('a row that is not an object is unreadable', readRulesRow('[1]') === null && readRulesRow('x') === null && readRulesRow('null') === null);
}

// ---------- 2. nothing saved: what the release before sends ----------
// (Reader search, issue #262, and Old links, issue #263, added menu links after the rules.)
// (Reader search, issue #262, added a menu link after the rules.)
const same = (s) => withoutEntranceScript(withoutSearchDetails(s)).replace(/("generated":\s*)"[^"]*"/g, '$1""').replace(/(\/_astro\/[^"' )]*?)\.[A-Za-z0-9_-]{8}\.(js|css)/g, '$1.$2').replaceAll(`localhost:${OLD_PORT}`, `localhost:${PORT}`)
  .replace(/<li[^>]*>\s*<a[^>]*href="\/admin\/(?:publishing-rules|search|google|redirects|site-check)"[\s\S]*?<\/li>/g, '').replace(/<a[^>]*href="\/admin\/(?:publishing-rules|search|google|redirects|site-check)"[\s\S]*?<\/a>/g, '')
  // The Scroll scenes choice came with #274; the release before has no such label, and its note names two designs.
  .replace(/<label class="ed-design"><input[^>]*value="scrollScenes"[^>]*>[\s\S]*?<\/label>/g, '').replaceAll('Feature, Photo essay and Scroll scenes', 'Feature and Photo essay')
  .replace(/data-beat="\d+"/g, '').replace(/( min="\d{4}-\d\d-\d\dT)\d\d:\d\d"/g, '$1"').replace(/\d{13,}/g, 'T').replace(/>\s+</g, '><');
async function unchanged(old) {
  section('nothing saved: the same pages and answers as the release before');
  const results = {};
  for (const [name, root, port, dir] of [['old', old, OLD_PORT, oldDir], ['new', ROOT, PORT, dataDir]]) {
    fs.rmSync(dir, { recursive: true, force: true });
    check(`${name}: starts`, await start(root, port, dir));
    await get('/', null, { base: name === 'old' ? OLD : BASE }); // waits for the first start's copy of the archive
    await sleep(2000);
    db = openDatabase(dir);
    seed(); seq = 0;
    const base = name === 'old' ? OLD : BASE, at = { base };
    const form = draft({ title: 'Synthetic form story', dek: '' }), own = draft({ by: 'e1', title: 'Synthetic own story' }), audio = draft({ by: 'e1', title: 'Synthetic recording', blocks: AUDIO, dek: '' });
    const out = {};
    const page = async (label, url, who) => { const r = await get(url, who, at); out[label] = `${r.status} ${same(r.text)}`; };
    const send = async (label, promise) => { const r = await promise; out[label] = `${r.status} ${r.loc.replace(/\d{13,}/g, 'T')} ${r.data ? same(JSON.stringify(r.data)) : ''}`; };
    for (const who of ['e1', 'writer']) await page(`editor, form story (${who})`, `/admin/drafts/${form}`, who);
    await page('editor, own story', `/admin/drafts/${own}`, 'e1');
    await page('editor, recording', `/admin/drafts/${audio}`, 'e1');
    await page('review', `/admin/review?draft=${audio}`, 'e1');
    await page('drafts list', '/admin', 'e1');
    await page('old home as administrator', '/admin', 'admin');
    await page('new home', '/admin/home', 'modern');
    await send('bulk confirm', req('e1', 'POST', '/admin/bulk', { action: 'publish', id: String(own), [`v_${own}`]: String(row(own).updated_at) }, at));
    await send('publish an own story, alone', post(`/api/admin/drafts/${own}/publish`, { version: String(row(own).updated_at), page_user: String(P.e1.id) }, 'e1', at));
    await send('studio', req(null, 'POST', '/api/publish', undefined, { ...at, headers: { Authorization: `Bearer ${PUBLISH}` }, json: { newsletter: { name: 'Synthetic Issue', issueDate: '2027-02-22' }, stories: [{ ref: 'a', title: 'Synthetic studio story', section: 'news', area: 'churches', author: 'Studio Author', body: 'A made-up body.', photos: [] }] } }));
    await send('agent guide', req(null, 'GET', '/api/agent/sections', undefined, { ...at, headers: { Authorization: `Bearer ${AGENT}` } }));
    for (const url of ['/', '/stories.json', '/rss.xml', '/api/navigation']) await page(url, url);
    out.audit = JSON.stringify(q("SELECT action, detail FROM audit_log ORDER BY id").map((a) => `${a.action} ${a.detail ?? ''}`));
    results[name] = out;
    db.close();
    await stop(port);
  }
  if (process.env.DUMP) fs.writeFileSync(process.env.DUMP, JSON.stringify(results));
  for (const key of Object.keys(results.old)) check(`same: ${key}`, results.old[key] === results.new[key], diff(results.old[key], results.new[key] ?? ''));
}

// ---------- 3. who may change them ----------
async function screen() {
  section('the screen, roles, conflicts, the second step');
  for (const who of ['e1', 'writer']) check(`${who}: the screen is refused`, (await get('/admin/publishing-rules', who)).status === 403 && (await saveRules(['ask'], { who })).status === 403);
  let r = await get('/admin/publishing-rules', 'admin');
  check('an administrator sees every rule off', r.status === 200 && RULE_KEYS.every((k) => r.text.includes(`value="${k}"`)) && !/name="on"[^>]*checked/.test(r.text) && r.text.includes('An author is always required'), String(r.status));
  r = await saveRules(['ask']);
  check('saved', r.status === 303 && version() === 1, `${r.status} ${r.loc}`);
  r = await saveRules(['summary'], { ver: 0 });
  check('an old version conflicts, keeps the ticks and says what is saved', r.status === 409 && /value="summary"[^>]*checked/.test(r.text) && r.text.includes('Saved now:') && version() === 1, String(r.status));
  r = await saveRules(['summary'], { pageUser: P.e1.id });
  check('a page opened by someone else is refused', r.status === 409 && version() === 1, String(r.status));
  r = await saveRules(['ask']);
  check('no change writes nothing', r.status === 303 && /unchanged/.test(r.loc) && version() === 1);
  run('UPDATE sessions SET fresh_at = ? WHERE user_id = ?', Date.now() - 3_600_000, P.admin.id);
  r = await saveRules([]);
  check('an old second step is asked for again, and nothing is saved', r.status === 401 && r.text.includes('name="code"') && version() === 1, String(r.status));
  run('UPDATE sessions SET fresh_at = ? WHERE user_id = ?', Date.now(), P.admin.id);
  await rules();
  const audit = q("SELECT detail FROM audit_log WHERE action = 'publishing.update' ORDER BY id");
  check('each save is audited with rule names only', audit.length === 2 && audit[0].detail === '{"version":1,"changed":["ask"]}', JSON.stringify(audit));
  r = await get('/admin/settings', 'modern');
  check('Settings lists it under Publishing', r.text.includes('href="/admin/publishing-rules"'));
  r = await get('/admin/settings?q=second+person', 'modern');
  check('Settings search finds the rule', r.text.includes('/admin/publishing-rules#rule-secondPerson'));
  run('UPDATE users SET status = \'disabled\' WHERE id IN (?, ?, ?, ?)', P.admin2.id, P.e1.id, P.e2.id, P.modern.id);
  r = await saveRules(['secondPerson']);
  check('one publisher: the second-person rule cannot be turned on, and it says so', r.status === 400 && r.text.includes('Only one person can publish') && !readRulesRow(one('SELECT config FROM publishing_rules').config).secondPerson, String(r.status));
  r = await get('/admin/publishing-rules', 'admin');
  check('its box is disabled and says why', /value="secondPerson"[^>]*disabled/.test(r.text) && r.text.includes('so this can’t be turned on'));
  run('UPDATE users SET status = \'active\' WHERE id IN (?, ?, ?, ?)', P.admin2.id, P.e1.id, P.e2.id, P.modern.id);
}

// ---------- 4. a second person, through every path ----------
async function secondPerson() {
  section('a second person: who may publish');
  await rules('secondPerson');
  const refused = async (what, who, id) => { const r = await publish(who, id); check(what, r.status === 303 && code(r) === 'second_person' && !published(id), `${code(r)} ${row(id).status}`); };
  const allowed = async (what, who, id) => { const r = await publish(who, id); check(what, published(id), `${code(r)}`); };

  let id = draft();
  await allowed('a submitted form story, unchanged: the publisher is the second person', 'e1', id);
  let r = await agent('/api/agent/stories', { title: 'Synthetic agent story', body: BODY, section: 'news', area: 'churches', author: 'Agent', dek: 'A synthetic summary.', sourceUrl: 'https://example.test/pr/1' });
  id = Number(one("SELECT id FROM drafts WHERE source = 'agent' ORDER BY id DESC LIMIT 1").id);
  await allowed('an agent draft, unchanged: the same', 'admin', id);
  id = draft();
  await edit('e1', id);
  await refused('a form story the publisher changed', 'e1', id);
  await allowed('the other editor may publish it', 'e2', id);

  id = draft({ by: 'e1' });
  await refused('their own draft', 'e1', id);
  id = draft({ by: 'admin' });
  await refused('an administrator is not exempt', 'admin', id);
  await act('admin', id, 'submit'); await act('admin', id, 'approve');
  await refused('approving your own change never counts', 'admin', id);

  id = draft({ by: 'e1' });
  await act('e1', id, 'submit');
  r = await act('e2', id, 'approve');
  check('another editor approves', row(id).review_state === 'approved', `${code(r)}`);
  await edit('e1', id, { dek: 'Changed after approval.' });
  check('a change ends the approval, the publisher’s own included', row(id).review_state === 'submitted', row(id).review_state);
  await refused('changed after it was approved', 'e1', id);
  await act('e2', id, 'approve');
  await allowed('approved again as it is now: its writer publishes', 'e1', id);
  check('publishing starts the count again', q('SELECT * FROM draft_authors WHERE draft_id = ?', id).length === 0 && q('SELECT * FROM draft_approvals WHERE draft_id = ?', id).length === 0);
  r = await get(`/admin/drafts/${id}`, 'e1');
  id = draft({ by: 'e1' });
  await act('e1', id, 'submit'); await act('e2', id, 'approve'); await act('e2', id, 'changes', { review_note: 'Please check the date.' });
  await refused('asking for changes takes the approval back', 'e1', id);

  id = draft();
  await act('e1', id, 'submit').catch(() => {});
  await act('e1', id, 'approve');
  const work = one('SELECT work_version w FROM drafts WHERE id = ?', id).w;
  await post(`/admin/drafts/${id}/notes`, { op: 'assign', work_version: String(work), assignee: String(P.e1.id), due: '2026-12-31', shown_assignee: '', shown_due: '', page_user: String(P.e1.id) }, 'e1');
  await post(`/admin/drafts/${id}/notes`, { op: 'note', note: 'A synthetic note.', page_user: String(P.e1.id) }, 'e1');
  check('(the assignment was stored)', row(id).assignee_id === P.e1.id, String(row(id).assignee_id));
  await allowed('approving, assigning, a due date and notes are not changes of content', 'e1', id);

  id = draft();
  await upload('e1', id);
  await refused('adding a photo is a change', 'e1', id);

  id = draft();
  await edit('e2', id, { dek: 'By the second editor.' });
  const rev = one('SELECT id FROM draft_revisions WHERE draft_id = ? ORDER BY id DESC LIMIT 1', id).id;
  await act('e1', id, 'restore-revision', { revision: String(rev) });
  await allowed('two people changed it (a restore is a change): either may publish', 'e1', id);
  id = draft();
  await edit('e1', id);
  await act('e1', id, 'restore-revision', { revision: String(one('SELECT id FROM draft_revisions WHERE draft_id = ? ORDER BY id DESC LIMIT 1', id).id) });
  await refused('restoring a revision is the restorer’s change', 'e1', id);

  id = draft();
  r = await req('e1', 'POST', '/admin/bulk', { action: 'edit', step: 'run', id: String(id), [`v_${id}`]: String(row(id).updated_at), tick_date: '1', e_date: '2026-12-05' });
  check('(bulk edit of a draft applied)', row(id).date === '2026-12-05', `${r.status} ${row(id).date}`);
  await refused('bulk editing a draft is a change', 'e1', id);

  // Edit a live story.
  id = draft(); await publish('e2', id);
  const slug = row(id).slug;
  const open = async (who) => { const res = await post('/api/admin/stories/edit', { slug }, who); return Number(/drafts\/(\d+)/.exec(res.loc)?.[1] ?? row(id).id); };
  let edited = await open('e1');
  if (row(edited).status === 'published') run("UPDATE drafts SET status = 'in_review' WHERE id = ?", edited);
  await allowed('a live story opened and published unchanged', 'e1', edited);
  edited = await open('e1');
  if (row(edited).status === 'published') await edit('e1', edited);
  else await edit('e1', edited);
  run("UPDATE drafts SET status = 'in_review' WHERE id = ? AND status = 'published'", edited);
  const liveDek = () => one('SELECT dek FROM stories WHERE slug = ?', slug).dek;
  const before = liveDek();
  r = await publish('e1', edited);
  check('publish changes to a live story, changed only by the publisher: refused', code(r) === 'second_person' && liveDek() === before, code(r));
  r = await publish('e2', edited);
  check('the other editor publishes the change', liveDek() === 'Changed by hand.', `${code(r)} ${liveDek()}`);

  section('a second person: schedules, bulk, Studio, live bulk edit, the agent');
  id = draft({ by: 'e1' });
  const at = new Date(Date.now() + 86_400_000).toISOString().slice(0, 16);
  r = await act('e1', id, 'schedule', { publish_at: at });
  check('scheduling your own draft is refused', code(r) === 'second_person' && row(id).publish_at === null, code(r));
  r = await act('e2', id, 'schedule', { publish_at: at });
  check('the other editor may schedule it', row(id).publish_at !== null, code(r));
  // Rewritten by its writer after the other editor scheduled it: nobody else has seen these words.
  const seen = draft({ by: 'e1', title: 'Synthetic scheduled untouched' }), rewritten = draft({ by: 'e1', title: 'Synthetic scheduled then rewritten' }), approved = draft({ by: 'e1', title: 'Synthetic scheduled, rewritten, approved', state: 'submitted' });
  for (const d of [seen, rewritten, approved]) await act('e2', d, 'schedule', { publish_at: at });
  for (const d of [rewritten, approved]) await edit('e1', d, { dek: 'Rewritten alone after it was scheduled.' });
  check('the edits were saved and the schedules kept', [rewritten, approved].every((d) => row(d).dek.startsWith('Rewritten alone') && row(d).publish_at !== null));
  r = await act('e2', approved, 'approve');
  check('(the other editor approved one of them as it is now)', row(approved).review_state === 'approved' && row(approved).publish_at !== null, code(r));
  run('UPDATE drafts SET publish_at = ? WHERE id IN (?, ?, ?)', Date.now() - 1000, seen, rewritten, approved);
  await start(ROOT, PORT, dataDir, { SCHEDULE_CHECK_MS: '300', SCHEDULE_START_DELAY_MS: '100', STORY_SYNC_TEST: '1', PUBLISH_TEST_HOLD_FILE: hold });
  await get('/');
  for (let i = 0; i < 50 && !(row(rewritten).publish_error && published(seen) && published(approved)); i++) await sleep(200);
  check('a schedule nobody touched publishes', published(seen), row(seen).publish_error);
  check('one rewritten since by its writer alone stops, and says why', !published(rewritten) && row(rewritten).publish_error === 'second_person', JSON.stringify([row(rewritten).status, row(rewritten).publish_error]));
  check('approved again after the rewrite, it publishes', published(approved), row(approved).publish_error);
  r = await get(`/admin/drafts/${rewritten}`, 'e2');
  check('the notice names who changed it, not who scheduled it', new RegExp(`id="scheduled-failed"[\\s\\S]{0,120}only ${one('SELECT name FROM users WHERE id = ?', P.e1.id).name} has changed it`).test(r.text), /id="scheduled-failed"[\s\S]{0,260}/.exec(r.text)?.[0]);
  r = await req('e1', 'POST', '/admin/bulk', { action: 'publish', id: String(draft({ by: 'e1', title: 'Synthetic bulk own' })) });
  const mine = draft({ by: 'e1', title: 'Synthetic bulk mine' }), theirs = draft({ by: 'e2', title: 'Synthetic bulk theirs' });
  const pick = [['action', 'publish'], ['id', String(mine)], [`v_${mine}`, String(row(mine).updated_at)], ['id', String(theirs)], [`v_${theirs}`, String(row(theirs).updated_at)]];
  r = await req('e1', 'POST', '/admin/bulk', pick);
  check('bulk: the confirmation says which will be held back, and why', (r.text.match(/data-held/g) ?? []).length === 1 && r.text.includes('only you have changed it'), String((r.text.match(/data-held/g) ?? []).length));
  r = await req('e1', 'POST', '/admin/bulk', [...pick, ['step', 'run']]);
  check('bulk: each item is held or published on its own', !published(mine) && published(theirs) && r.text.includes('A second person has to approve this'), `${row(mine).status} ${row(theirs).status}`);
  const stories = () => JSON.stringify(q('SELECT slug, rev, date, dek FROM stories ORDER BY slug'));
  let was = stories();
  r = await studio('Synthetic studio blocked');
  check('Studio: the whole request is refused with a clear reason', r.status === 400 && /second person/.test(r.data.error) && r.data.ref === 'a' && stories() === was, `${r.status} ${r.text.slice(0, 200)}`);
  r = await req('e2', 'POST', '/admin/bulk', { action: 'editstory', step: 'run', slug, tick_date: '1', e_date: '2026-12-09' });
  check('bulk edit of a live story is refused, and says why', stories() === was && r.text.includes('second person has to approve changes to live stories'), `${r.status}`);
  r = await act('e1', draft({ by: 'e1' }), 'unschedule');
  check('unschedule is never held', r.status === 303 && code(r) !== 'second_person', code(r));
  id = draft({ by: 'e1' });
  r = await act('e1', id, 'reject');
  check('reject is never held', row(id).status === 'rejected', code(r));
  r = await post('/api/admin/drafts/unpublish', { slug, page_user: String(P.e2.id) }, 'e2').catch(() => null);
  r = await req('e1', 'POST', '/admin/bulk', { action: 'unpublish', step: 'run', slug });
  check('unpublish is never held', one('SELECT status FROM stories WHERE slug = ?', slug).status === 'unpublished', `${r.status} ${one('SELECT status FROM stories WHERE slug = ?', slug).status}`);
  const agentDraft = draft({ by: 'e1' });
  run("INSERT INTO audit_log (user_id, action, target, at) VALUES (NULL, 'draft.approve', ?, ?)", `draft:${agentDraft}`, Date.now());
  await refused('nothing but a person’s Approve counts', 'e1', agentDraft);

  section('a second person: what the screens say');
  id = draft({ by: 'e1' });
  r = await get(`/admin/drafts/${id}`, 'e1');
  check('the Publish tab says who changed it and what to do', /<li data-second-person>[^<]*only you have changed it[^<]*Ask another editor to approve it/.test(r.text), /<li data-second-person[^<]*<?/.exec(r.text)?.[0]);
  check('and offers to send it for review', r.text.includes(`/api/admin/drafts/${id}/submit`));
  r = await get(`/admin/drafts/${id}`, 'e2');
  check('the other editor is not warned', !r.text.includes('data-second-person'));
  check('and is told they can publish it, not to find someone else', r.text.includes('Nobody has sent this for review. You can publish it when it is ready.'));
  // Someone who can publish elsewhere, but not open this draft, is no help.
  run("UPDATE users SET status = 'disabled' WHERE id IN (?, ?, ?, ?)", P.admin2.id, P.e1.id, P.e2.id, P.modern.id);
  person('kids', 'editor', 'section_editor');
  run("INSERT INTO user_sections (user_id, section) VALUES (?, 'kids')", P.kids.id);
  const news = draft({ by: 'admin', title: 'Synthetic news nobody can approve' });
  r = await get(`/admin/drafts/${news}`, 'admin');
  check('when the only other publisher can’t open it, the way out is said', r.text.includes('Nobody else can open and approve this draft right now') && !r.text.includes('Ask another editor to approve it.'), /<li data-second-person[^<]*/.exec(r.text)?.[0]);
  run("UPDATE users SET status = 'active' WHERE id IN (?, ?, ?, ?)", P.admin2.id, P.e1.id, P.e2.id, P.modern.id);
  run("UPDATE users SET status = 'disabled' WHERE id = ?", P.kids.id);
  const taken = draft();
  await edit('e1', taken);
  r = await get(`/admin/review?draft=${taken}`, 'e1');
  id = taken;
  check('Review says it too', r.text.includes(`data-shown="${id}"`) && r.text.includes('only you have changed it'), String(r.status));

  section('fewer than two publishers later');
  run("UPDATE users SET status = 'disabled' WHERE id IN (?, ?, ?, ?)", P.admin2.id, P.e1.id, P.e2.id, P.modern.id);
  id = draft({ by: 'admin' });
  await refused('nothing is let through', 'admin', id);
  r = await get(`/admin/drafts/${id}`, 'admin');
  check('publishing says who can turn the rule off', r.text.includes('Nobody else can open and approve this draft right now') && r.text.includes('turn this rule off under Settings, Publishing'));
  r = await get('/admin', 'admin');
  check('the old Home shows a notice to administrators', r.text.includes('id="second-person-stuck"'));
  run('UPDATE users SET new_dashboard = 1 WHERE id = ?', P.admin.id);
  r = await get('/admin/home', 'admin');
  check('and so does the new Home', r.text.includes('id="second-person-stuck"'));
  r = await get('/admin/publishing-rules', 'admin');
  check('and the screen', r.text.includes('id="second-person-stuck"') && /value="secondPerson"[^>]*checked/.test(r.text) && !/value="secondPerson"[^>]*disabled/.test(r.text));
  if (SHOTS) await shot('home-stuck', '/admin/home', 'admin');
  run('UPDATE users SET new_dashboard = 0 WHERE id = ?', P.admin.id);
  await rules();
  await allowed('turned off by an administrator: it publishes', 'admin', id);
  run("UPDATE users SET status = 'active' WHERE id IN (?, ?, ?, ?)", P.admin2.id, P.e1.id, P.e2.id, P.modern.id);
}

// ---------- 5. required before publishing ----------
async function required() {
  const cases = [
    ['summary', 'summary_required', () => draft({ dek: '' })],
    ['transcript', 'transcript_required', () => draft({ blocks: AUDIO })],
    ['photoAlt', 'photo_alt_required', async () => { const id = draft(); await upload('e1', id); return id; }],
  ];
  for (const [rule, want, make] of cases) {
    section(`required: ${rule}`);
    await rules();
    const scheduled = await make(), live = await make();
    const at = new Date(Date.now() + 86_400_000).toISOString().slice(0, 16);
    await act('e2', scheduled, 'schedule', { publish_at: at });
    await publish('e2', live);
    check('(published while the rule was off)', published(live));
    await rules(rule);
    let id = await make();
    let r = await publish('e2', id);
    check('single publish is refused with its own code', code(r) === want && !published(id), code(r));
    r = await act('e2', id, 'schedule', { publish_at: at });
    check('so is scheduling', code(r) === want && row(id).publish_at === null, code(r));
    const words = { summary_required: 'Add a summary before publishing.', transcript_required: 'Add a transcript to every recording and video before publishing.', photo_alt_required: 'Add a description to every photo, in the Photos card, before publishing.' }[want];
    r = await get(`/admin/drafts/${id}`, 'e2');
    const inEditor = { summary: 'Summary is missing', transcript: 'A recording or video has no transcript', photoAlt: 'photo has no description' }[rule];
    check('the Publish tab names it, with a link', new RegExp(`<li[^>]*>\\s*<a href="#[a-z-]+"[^>]*>[^<]*${inEditor}`).test(r.text));
    if (rule === 'transcript') check('the “you can still publish” advice is gone', !r.text.includes('id="audio-advice"'));
    r = await get(`/admin/review?draft=${id}`, 'e2');
    check('Review lists it', r.text.includes(rule === 'photoAlt' ? 'A photo has no description' : words), words);
    if (rule === 'transcript') check('Review drops its “you can still publish” too', !r.text.includes('You can still publish'));
    r = await req('e2', 'POST', '/admin/bulk', { action: 'publish', id: String(id), [`v_${id}`]: String(row(id).updated_at) });
    check('the bulk confirmation says so', r.text.includes(`Won’t be published: ${words}`));
    r = await req('e2', 'POST', '/admin/bulk', { action: 'publish', step: 'run', id: String(id), [`v_${id}`]: String(row(id).updated_at) });
    check('bulk publish refuses it in the same words', !published(id) && r.text.includes(words), String(r.status));
    const writer = draft({ by: 'writer', dek: rule === 'summary' ? '' : 'A synthetic summary.', blocks: rule === 'transcript' ? AUDIO : null });
    if (rule === 'photoAlt') await upload('writer', writer);
    r = await act('writer', writer, 'submit');
    check('a writer cannot send it for review without it', /e=review_incomplete/.test(r.loc) && r.loc.includes(want), r.loc);

    // Publish changes to the live story.
    const open = await post('/api/admin/stories/edit', { slug: row(live).slug }, 'e2');
    const again = Number(/drafts\/(\d+)/.exec(open.loc)?.[1] ?? live);
    run("UPDATE drafts SET status = 'in_review' WHERE id = ?", again);
    r = await publish('e2', again);
    check('publishing changes to a live story is refused too', code(r) === want, code(r));
    run("UPDATE drafts SET status = 'published' WHERE id = ?", again);

    // Bulk edit of the live story.
    const was = one('SELECT date FROM stories WHERE slug = ?', row(live).slug).date;
    r = await req('e2', 'POST', '/admin/bulk', { action: 'editstory', step: 'run', slug: row(live).slug, tick_date: '1', e_date: '2026-12-11' });
    check('bulk editing a live story that would not meet it is refused', one('SELECT date FROM stories WHERE slug = ?', row(live).slug).date === was && r.text.includes(words), String(r.status));

    // The scheduler stops it at its time.
    run('UPDATE drafts SET publish_at = ? WHERE id = ?', Date.now() - 1000, scheduled);
    await start(ROOT, PORT, dataDir, { SCHEDULE_CHECK_MS: '300', SCHEDULE_START_DELAY_MS: '100', STORY_SYNC_TEST: '1', PUBLISH_TEST_HOLD_FILE: hold });
    await get('/');
    for (let i = 0; i < 50 && !row(scheduled).publish_error; i++) await sleep(200);
    const s = row(scheduled);
    check('the scheduler stops at once and keeps the reason', s.status === 'new' && s.publish_error === want && s.publish_fail_count >= 3, JSON.stringify([s.status, s.publish_error, s.publish_fail_count]));
    r = await get('/admin/home', 'modern');
    check('Home names it and says why', r.text.includes(`Scheduled publish stopped: ${words}`), /Scheduled publish[^<]*/.exec(r.text)?.[0]);
    r = await get(`/admin/drafts/${scheduled}`, 'e2');
    check('its editor says why', new RegExp(`id="scheduled-failed"[\\s\\S]{0,200}${words}`).test(r.text));
    run('UPDATE drafts SET publish_at = NULL WHERE id = ?', scheduled);
  }

  section('required: notices, photos in Studio, recordings in modules');
  await rules('summary', 'noticesExempt');
  let id = draft({ dek: '', announcement: JSON.stringify({ kind: 'announcement', links: [] }) });
  await publish('e2', id);
  check('an exempt announcement needs no summary', published(id));
  id = draft({ dek: '' });
  check('a story still does', code(await publish('e2', id)) === 'summary_required');
  await rules('summary');
  id = draft({ dek: '', announcement: JSON.stringify({ kind: 'announcement', links: [] }) });
  check('without the exemption an announcement needs one too', code(await publish('e2', id)) === 'summary_required');
  let was = one('SELECT COUNT(*) n FROM stories').n;
  let r = await studio('Synthetic studio without summary');
  check('Studio: refused with the publish check’s words', r.status === 400 && r.data.error === 'Add a summary before publishing.' && one('SELECT COUNT(*) n FROM stories').n === was, r.text);
  r = await studio('Synthetic studio with summary', { dek: 'A made-up summary.' });
  check('Studio: with one it publishes', r.status === 200, r.text.slice(0, 200));
  await rules('photoAlt');
  was = one('SELECT COUNT(*) n FROM stories').n;
  r = await studio('Synthetic studio photo', { photos: [{ url: 'data:image/webp;base64,' + IMG.toString('base64') }] });
  check('Studio: a photo without a description is refused (a title is not one)', r.status === 400 && /description/.test(r.data.error) && one('SELECT COUNT(*) n FROM stories').n === was, r.text.slice(0, 200));
  // Pictures written in the text itself.
  const bare = 'A picture in the story text has no description';
  const withBody = (body, blocks = null) => { const d = draft({ blocks }); run('UPDATE drafts SET body = ? WHERE id = ?', body, d); return d; };
  id = withBody(`${BODY}\n\n![](https://example.org/x.jpg)`);
  r = await publish('e2', id);
  check('a picture in the text without a description is refused', code(r) === 'image_alt_required' && !published(id), code(r));
  check('the editor and Review say so', (await get(`/admin/drafts/${id}`, 'e2')).text.includes('A picture in the text has no description') && (await get(`/admin/review?draft=${id}`, 'e2')).text.includes(bare));
  id = withBody(BODY, JSON.stringify([{ type: 'text', id: 'p1', text: `${BODY}\n\n![ ](https://example.org/x.jpg)` }]));
  check('so is one in a text module', code(await publish('e2', id)) === 'image_alt_required');
  r = await get(`/admin/drafts/${id}`, 'e2');
  check('the editor opens it and says so', r.status === 200 && r.text.includes('A picture in the text has no description'), String(r.status));
  r = await get(`/admin/drafts/${withBody(BODY, JSON.stringify([{ type: 'text', id: 'p1', text: BODY }]))}`, 'e2');
  check('a story built from modules without pictures opens as usual', r.status === 200 && !r.text.includes('A picture in the text has no description'), String(r.status));
  id = withBody(`${'>'.repeat(9000)} ![](https://example.org/x.jpg)`);
  r = await get(`/admin/drafts/${id}`, 'e2');
  check('text nested thousands deep still opens', r.status === 200, String(r.status));
  id = withBody(`${BODY}\n\n![A made-up lantern](https://example.org/x.jpg)\n\n\`![](x)\` and \\![](https://example.org/y)`);
  r = await publish('e2', id);
  check('described, in code or escaped, it publishes', published(id), code(r));
  r = await studio('Synthetic studio bare picture', { body: `${BODY}\n\n![](https://example.org/x.jpg)` });
  // Studio's text is escaped on the way in, so it can never hold a picture: it publishes, and shows the characters.
  const studioPage = await get(new URL(r.data.stories[0].url).pathname);
  check('Studio: what looks like a picture is only text there', r.status === 200 && !studioPage.text.includes('src="https://example.org/x.jpg"') && studioPage.text.includes('example.org/x.jpg'), String(studioPage.status));
  await rules('transcript');
  id = draft({ blocks: AUDIO.replace('"transcript":""', '"transcript":"The words that were said."') });
  await publish('e2', id);
  check('a recording with a transcript publishes', published(id), row(id).publish_error ?? '');
  const { contentRuleCodes, NO_RULES } = await import(path.join(process.cwd(), 'src/lib/publishing-rules.ts'));
  const clip = (extra) => contentRuleCodes({ ...NO_RULES, transcript: true }, { kind: null, dek: '', photoAlts: [], blocks: [{ type: 'clip', id: 'c1', file: 'a'.repeat(64) + '.mp4', ...extra }] }).join();
  check('an uploaded video needs one too, but not a silent loop', clip({}) === 'transcript_required' && clip({ transcript: ' ' }) === 'transcript_required' && clip({ transcript: 'The words.' }) === '' && clip({ loop: true }) === '' && clip({ file: '' }) === '');
}

// ---------- 6. ask before publishing ----------
async function ask() {
  section('ask before publishing');
  await rules('ask');
  const id = draft({ by: 'e1' });
  let r = await get(`/admin/drafts/${id}`, 'e1');
  check('the editor’s Publish goes to the question', r.text.includes(`action="/admin/drafts/${id}/publish"`));
  r = await act('e1', id, 'publish');
  check('a press from an older page is shown the question, not published', r.loc === `/admin/drafts/${id}/publish` && !published(id), r.loc);
  r = await get(`/admin/drafts/${id}/publish`, 'e1');
  check('the question says what will happen', r.status === 200 && r.text.includes('What will happen') && r.text.includes('Yes, publish now') && !published(id), String(r.status));
  r = await post(`/admin/drafts/${id}/publish`, { version: String(row(id).updated_at), page_user: String(P.e1.id) }, 'e1');
  check('the editor’s post asks too', r.status === 200 && r.text.includes('Yes, publish now') && !published(id), String(r.status));
  r = await post(`/admin/drafts/${id}/publish`, { version: '1', page_user: String(P.e1.id), step: 'publish', shownKind: 'none', was: 'none' }, 'e1');
  check('a yes to an old version publishes nothing', r.status === 409 && !published(id), String(r.status));
  r = await post(`/admin/drafts/${id}/publish`, { version: String(row(id).updated_at), page_user: String(P.e1.id), step: 'publish', shownKind: 'none', was: 'none' }, 'e1');
  check('yes publishes', published(id) && /n=published/.test(r.loc), `${r.status} ${r.loc}`);
  const open = await post('/api/admin/stories/edit', { slug: row(id).slug }, 'e1');
  const again = Number(/drafts\/(\d+)/.exec(open.loc)?.[1] ?? id);
  run("UPDATE drafts SET status = 'in_review' WHERE id = ?", again);
  r = await post(`/admin/drafts/${again}/publish`, { version: String(row(again).updated_at), page_user: String(P.e1.id), publishNote: 'none' }, 'e1');
  check('a quiet change to a live story is confirmed first too', r.status === 200 && r.text.includes('Publish changes without a note') && !published(again), String(r.status));
  await act('e1', again, 'submit').catch(() => {});
  r = await get(`/admin/review?draft=${draft()}`, 'e1');
  check('Review’s own second press counts, and says so to the server', /name="confirmed" value="1"/.test(r.text));
  const bulk = draft();
  await req('e1', 'POST', '/admin/bulk', { action: 'publish', step: 'run', id: String(bulk), [`v_${bulk}`]: String(row(bulk).updated_at) });
  check('a confirmed bulk publish counts as asking', published(bulk));
  await rules('ask', 'summary');
  const bare = draft({ dek: '' });
  r = await get(`/admin/drafts/${bare}/publish`, 'e1');
  check('the question offers no button that would fail, and says why', r.text.includes('id="publish-stops"') && r.text.includes('Add a summary before publishing.') && !r.text.includes('Yes, publish now'));
  await rules('ask');
}

// ---------- 7. a rule changed while a publish is under way ----------
async function race() {
  section('a rule turned on by another process between the check and the write');
  await rules();
  await start(ROOT, PORT, dataDir, { STORY_SYNC_TEST: '1', PUBLISH_TEST_HOLD_FILE: hold });
  for (const [rule, want, make] of [['summary', 'summary_required', () => draft({ dek: '' })], ['secondPerson', 'second_person', () => draft({ by: 'e1' })]]) {
    run('DELETE FROM publishing_rules');
    const id = make();
    fs.writeFileSync(hold, '');
    const pending = publish('e1', id);
    await sleep(700);
    run("INSERT INTO publishing_rules (id, config, version, updated_at) VALUES (1, ?, 1, ?)", JSON.stringify({ [rule]: true }), Date.now());
    fs.rmSync(hold);
    const r = await pending;
    check(`${rule}: checked again inside the transaction`, code(r) === want && !published(id) && one('SELECT COUNT(*) n FROM stories WHERE title = ?', row(id).title).n === 0, `${code(r)} ${row(id).status}`);
  }
  run('DELETE FROM publishing_rules');
  await start(ROOT, PORT, dataDir);
}

// ---------- 8. in a browser ----------
let chromium;
async function open(who, width, js = true) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: js, reducedMotion: 'reduce' });
  await context.addCookies([{ name: '__Host-imc_session', value: P[who].token, domain: 'localhost', path: '/', secure: true, httpOnly: true }]);
  return context;
}
async function shot(name, url, who, then) {
  for (const width of [390, 1280]) {
    const context = await open(who, width), tab = await context.newPage();
    await tab.goto(BASE + url, { waitUntil: 'networkidle' });
    await then?.(tab);
    const wide = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${name} fits at ${width}px`, wide <= 0, String(wide));
    fs.mkdirSync(SHOTS, { recursive: true });
    await tab.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: true });
    await context.close();
  }
}
async function inBrowser() {
  section('without JavaScript at 360px');
  await rules();
  let context = await open('admin', 360, false), tab = await context.newPage();
  await tab.goto(BASE + '/admin/publishing-rules');
  for (const name of ['A second person must approve', 'Ask before publishing', 'A summary', 'A description for every photo', 'A transcript for every recording and video']) await tab.getByLabel(name, { exact: true }).check();
  await Promise.all([tab.waitForURL(/n=saved/), tab.getByRole('button', { name: 'Save' }).click()]);
  check('the screen saves', RULE_KEYS.filter((k) => readRulesRow(one('SELECT config FROM publishing_rules').config)[k]).length === 5);
  const small = async (sel) => tab.evaluate((s) => [...document.querySelectorAll(s)].filter((e) => e.getBoundingClientRect().height < 44).length, sel);
  check('360px: 44px controls, no sideways scroll', (await small('.pr-item label, .pr-form button')) === 0 && (await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
  await tab.focus('input[value="transcript"]');
  await tab.keyboard.press('Space');
  await Promise.all([tab.waitForURL(/n=saved/), tab.press('input[value="transcript"]', 'Enter')]);
  check('keyboard: Space and Enter save', !readRulesRow(one('SELECT config FROM publishing_rules').config).transcript);
  await context.close();

  const mine = draft({ by: 'e1', title: 'Synthetic lantern supper', dek: '' });
  context = await open('e1', 360, false); tab = await context.newPage();
  await tab.goto(`${BASE}/admin/drafts/${mine}`);
  await tab.fill('#f-title', 'Synthetic lantern supper, retitled');
  await Promise.all([tab.waitForURL(/e=|publish/), tab.locator('#publish-form button[type="submit"]').click()]);
  await tab.goto(`${BASE}/admin/drafts/${mine}`);
  check('no JavaScript: a held publish leaves the draft as saved', !published(mine) && row(mine).title !== '');
  await tab.fill('#f-title', 'Typed, then saved');
  await Promise.all([tab.waitForURL(/n=saved/), tab.locator('#save-btn:visible, #mobile-save-btn:visible').first().click()]);
  check('no JavaScript: a draft a rule holds still saves', row(mine).title === 'Typed, then saved');
  await rules('summary');
  const item = draft({ title: 'Synthetic review item', dek: '' });
  await tab.goto(`${BASE}/admin/review?draft=${item}`);
  await tab.fill('#rv-title', 'Typed in Review without scripts');
  await tab.locator('details[data-confirm="publish"] summary').click();
  await Promise.all([tab.waitForURL(/e=/), tab.getByRole('button', { name: 'Yes, publish now' }).click()]);
  check('no JavaScript, Review: refused with the reason, and the typed words are kept', row(item).title === 'Typed in Review without scripts' && !published(item) && (await tab.content()).includes('Add a summary before publishing.'), tab.url());
  await tab.fill('#rv-dek', 'A summary typed in Review.');
  await tab.locator('details[data-confirm="publish"] summary').click();
  await Promise.all([tab.waitForLoadState('load'), tab.getByRole('button', { name: 'Yes, publish now' }).click()]);
  await tab.waitForURL(/done=|e=/);
  check('no JavaScript, Review: with it typed, it publishes', published(item), `${tab.url()}`);
  await rules('ask');
  const asked = draft({ by: 'e1' });
  await tab.goto(`${BASE}/admin/drafts/${asked}`);
  await Promise.all([tab.waitForURL(/publish$/), tab.locator('#publish-form button[type="submit"]').click()]);
  check('no JavaScript: Publish asks', (await tab.content()).includes('Yes, publish now') && !published(asked));
  check('360px: the question fits, with 44px buttons', (await small('#ask-form button')) === 0 && (await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
  await Promise.all([tab.waitForURL(/n=published/), tab.getByRole('button', { name: 'Yes, publish now' }).click()]);
  check('no JavaScript: yes publishes', published(asked));
  await context.close();

  section('both editors and Review with JavaScript');
  await rules('secondPerson', 'summary', 'photoAlt', 'transcript', 'ask');
  for (const width of [390, 1280]) {
    const id = draft({ by: 'e1', title: `Synthetic held ${width}`, dek: '' });
    context = await open('e1', width); tab = await context.newPage();
    const errors = []; tab.on('pageerror', (e) => errors.push(e.message)); tab.on('dialog', (d) => d.accept());
    await tab.goto(`${BASE}/admin/drafts/${id}#review`, { waitUntil: 'networkidle' });
    const shown = () => tab.locator('.ed-problems li:visible').allInnerTexts();
    check(`${width}: the Publish tab shows the summary and the second person`, (await shown()).some((t) => t.includes('Summary is missing')) && (await shown()).some((t) => t.includes('second person')), JSON.stringify(await shown()));
    await tab.locator('#f-dek').evaluate((e) => { e.value = 'Typed just now.'; e.dispatchEvent(new Event('input', { bubbles: true })); });
    check(`${width}: typing the summary clears its line, not the rule's`, !(await shown()).some((t) => t.includes('Summary is missing')) && (await shown()).some((t) => t.includes('second person')), JSON.stringify(await shown()));
    await Promise.all([tab.waitForURL(/publish$/), tab.locator('#publish-form button[type="submit"]').click()]);
    check(`${width}: Publish saves what was typed and asks, saying why it cannot go`, row(id).dek === 'Typed just now.' && (await tab.locator('#publish-stops').innerText()).includes('second person') && !published(id), row(id).dek);
    await tab.goto(`${BASE}/admin/drafts/${id}/canvas`).catch(() => {});
    await tab.goto(`${BASE}/admin/drafts/${id}`, { waitUntil: 'networkidle' });
    const view = tab.getByRole('button', { name: /Try the new editor/ });
    if (await view.count()) {
      await view.first().click();
      const publishTab = tab.locator('[data-studio-tab="review"]');
      await publishTab.waitFor({ state: 'attached', timeout: 15000 }).catch(() => {});
      if (width < 1024) await tab.locator('button:visible', { hasText: /^Publish$/ }).last().click().catch(() => {});
      else await publishTab.click().catch(() => {});
      const text = await tab.locator('#studio-panel-review .ed-problems').innerText({ timeout: 5000 }).catch(() => '');
      check(`${width}: the new editor's panel shows the same problem`, text.includes('second person'), text);
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await tab.screenshot({ path: path.join(SHOTS, `canvas-publish-${width}.png`) }); }
      await tab.evaluate(() => localStorage.removeItem('imc.storyEditor.view.v1'));
    } else check(`${width}: (the new editor is offered)`, false);
    const checked = draft({ title: `Synthetic form story ${width}` });
    await edit('e1', checked);
    await tab.goto(`${BASE}/admin/review?draft=${checked}`, { waitUntil: 'networkidle' });
    check(`${width}: Review lists the rule`, (await tab.locator('.rv-bad').allInnerTexts()).some((t) => t.includes('second person')));
    await tab.fill('#rv-title', `Typed in Review ${width}`);
    await tab.locator('details[data-confirm="publish"] summary').click();
    await tab.getByRole('button', { name: 'Yes, publish now' }).click();
    await tab.waitForURL(/e=second_person/, { timeout: 15000 });
    check(`${width}: Review refuses and keeps the words`, row(checked).title === `Typed in Review ${width}` && !published(checked), row(checked).title);
    check(`${width}: no script errors`, errors.length === 0, errors.join());
    await context.close();
  }

  if (SHOTS) {
    section('screenshots');
    await shot('settings', '/admin/publishing-rules', 'admin');
    const second = draft({ by: 'e1', title: 'Synthetic story waiting for a second person' });
    await shot('publish-tab-second-person', `/admin/drafts/${second}#review`, 'e1');
    const bare = draft({ title: 'Synthetic story with things missing', dek: '', blocks: AUDIO });
    await upload('e2', bare);
    await shot('publish-tab-missing', `/admin/drafts/${bare}#review`, 'e1');
    await act('e2', bare, 'submit').catch(() => {});
    await shot('review', `/admin/review?draft=${bare}`, 'e1');
    await shot('confirm', `/admin/drafts/${draft({ title: 'Synthetic story to be confirmed' })}/publish`, 'e1');
    await shot('confirm-stopped', `/admin/drafts/${bare}/publish`, 'e1');
    const stopped = draft({ title: 'Synthetic stopped schedule' });
    run("UPDATE drafts SET publish_at = ?, publish_at_by = ?, publish_fail_count = 3, publish_error = 'second_person' WHERE id = ?", Date.now() - 1000, P.e1.id, stopped);
    await shot('home-schedule-stopped', '/admin/home', 'modern');
  }
  await rules();
}

// ---------- 9. a damaged row, and the release before ----------
async function damaged(old) {
  section('a damaged or missing row');
  await start(ROOT, PORT, dataDir);
  run('DELETE FROM publishing_rules');
  logs.length = 0;
  await get(`/admin/drafts/${draft({ by: 'e1' })}`, 'e1'); await get(`/admin/drafts/${draft({ by: 'e1' })}`, 'e1');
  check('no row: every rule off, said once', logs.join('').split('[publishing-rules] none saved').length === 2, logs.join('').slice(0, 300));
  run("INSERT INTO publishing_rules (id, config, version, updated_at) VALUES (1, '{}', 1, 1)");
  run('PRAGMA ignore_check_constraints = ON');
  run("UPDATE publishing_rules SET config = '[\"secondPerson\"]'");
  run('PRAGMA ignore_check_constraints = OFF');
  logs.length = 0;
  let id = draft({ by: 'e1', dek: '' });
  await publish('e1', id); const other = draft({ by: 'e1' }); await publish('e1', other);
  check('an unreadable row: every rule off', published(id) && published(other));
  check('and said once', logs.join('').split('could not be read').length === 2, logs.join('').slice(0, 300));
  const r = await get('/admin/publishing-rules', 'admin');
  check('the screen says so', r.text.includes('The saved rules could not be read'));
  if (old) {
    section('the release before on the newer database');
    run('DELETE FROM publishing_rules');
    await rules('secondPerson', 'summary', 'photoAlt', 'transcript', 'ask');
    await stop(PORT);
    check('it starts', await start(old, OLD_PORT, dataDir));
    id = draft({ by: 'e1', dek: '' });
    await post(`/api/admin/drafts/${id}/save`, editFields(id, { version: String(row(id).updated_at), title: 'Edited by the release before', page_user: String(P.e1.id) }), 'e1', { base: OLD, headers: { Accept: 'text/html' } });
    const res = await post(`/api/admin/drafts/${id}/publish`, { version: String(row(id).updated_at), page_user: String(P.e1.id) }, 'e1', { base: OLD });
    check('it saves and publishes: the rules are ignored', published(id), res.loc);
    check('the row is left alone', readRulesRow(one('SELECT config FROM publishing_rules').config).secondPerson);
    id = draft({ by: 'e1' });
    run("UPDATE drafts SET created_by = created_by WHERE id = ?", id);
    await post(`/api/admin/drafts/${id}/save`, editFields(id, { version: String(row(id).updated_at), dek: 'Changed while rolled back.', page_user: String(P.e1.id) }), 'e1', { base: OLD, headers: { Accept: 'text/html' } });
    await stop(OLD_PORT);
    check('updated again', await start(ROOT, PORT, dataDir));
    check('a change made while rolled back still counts', code(await publish('e1', id)) === 'second_person');
  }
}

// ---------- 10. a database the release before made ----------
async function upgrade(old) {
  section('the migration on a database made by the release before');
  await stop(PORT);
  db.close();
  for (const k of Object.keys(P)) delete P[k];
  fs.rmSync(oldDir, { recursive: true, force: true });
  check('the release before starts', await start(old, OLD_PORT, oldDir));
  db = openDatabase(oldDir);
  seed();
  const at = { base: OLD, headers: { Accept: 'text/html' } };
  const made = await post('/api/admin/drafts/new', {}, 'e1', at);
  const own = Number(/drafts\/(\d+)/.exec(made.loc)?.[1]);
  const form = draft({ title: 'Synthetic form story from before' }), untouched = draft({ title: 'Synthetic form story left alone' });
  await post(`/api/admin/drafts/${form}/save`, editFields(form, { version: String(row(form).updated_at), dek: 'Changed before the update.', page_user: String(P.e2.id) }), 'e2', at);
  // The columns that release has; later migrations may add others.
  const names = q('PRAGMA table_info(drafts)').map((c) => c.name).join(', ');
  const columns = () => JSON.stringify(q(`SELECT ${names} FROM drafts ORDER BY id`));
  const was = columns();
  db.close();
  await stop(OLD_PORT);
  check('this release starts on it', await start(ROOT, PORT, oldDir));
  db = openDatabase(oldDir);
  const authors = (id) => q('SELECT user_id u FROM draft_authors WHERE draft_id = ? ORDER BY u', id).map((r) => r.u).join();
  check('no draft was changed', columns() === was);
  check('who started or changed an open draft is filled in', authors(own) === String(P.e1.id) && authors(form) === String(P.e2.id) && authors(untouched) === '', JSON.stringify([own, authors(own), authors(form), authors(untouched)]));
  await rules('secondPerson');
  check('so the rule holds for it at once', code(await publish('e2', form)) === 'second_person' && !published(form));
  await publish('e2', untouched);
  check('and an unchanged form story is still publishable', published(untouched));
}

try {
  table();
  const old = release(process.env.BASE_REF || 'bd3c30f');
  check('the release before was built', !!old);
  const playwright = findPlaywright();
  if (playwright) {
    ({ chromium } = playwright);
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  }
  if (old) await unchanged(old);
  for (const k of Object.keys(P)) delete P[k];
  check('the server starts', await start(ROOT, PORT, dataDir));
  fs.rmSync(dataDir, { recursive: true, force: true });
  check('on an empty data folder', await start(ROOT, PORT, dataDir));
  db = openDatabase(dataDir);
  seed();
  await screen();
  await secondPerson();
  await required();
  await ask();
  await race();
  if (browser) await inBrowser();
  await damaged(old);
  if (old) await upgrade(old);
} catch (err) {
  fails++;
  console.log('FAIL  stopped: ' + (err?.stack || err));
  console.log(logs.slice(-15).join(''));
} finally {
  await browser?.close();
  for (const port of [...servers.keys()]) await stop(port);
  db?.close();
  if (!process.env.KEEP) fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
