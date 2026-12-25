#!/usr/bin/env node
// Story data written by a newer version (issue #195 rollback safety): a module type this version does not know, bad JSON
// or a wrong shape in story_blocks. Public pages keep working from the Markdown body, and nothing may rewrite the stored
// modules. Synthetic data only, throwaway DATA_DIR folders. npm run build first.
// [PORT=5560] [PUBLIC_ONLY=1] node scripts/test-unknown-modules.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 5560);
const BASE = `http://localhost:${PORT}`;
const AGENT = 'synthetic-unknown-agent-' + 'a'.repeat(40);
const PUBLISH = 'synthetic-unknown-publish-' + 'p'.repeat(40);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-unknown-'));
let checks = 0, server, db;
const logs = [];
const check = (label, condition, extra = '') => { assert.ok(condition, `${label} ${extra}`); checks++; console.log(`PASS ${label}`); };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const today = new Date().toISOString().slice(0, 10);
const env = (dir) => ({ ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-unknown-auth-' + 'x'.repeat(40),
  RESEND_API_KEY: '', EMAIL_API_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', TURNSTILE_SECRET_KEY: '', AGENT_API_TOKEN: AGENT, PUBLISH_TOKEN: PUBLISH, SCHEDULE_CHECK_MS: '200', SCHEDULE_START_DELAY_MS: '0' });
async function start(dir) {
  server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: ROOT, env: env(dir), stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(String(d))); server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 100; i++) { try { if ((await fetch(BASE + '/admin/login')).status === 200) return; } catch { /* starting */ } await delay(100); }
  throw new Error('server did not start: ' + logs.join(''));
}
const stop = async () => { if (server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); } };
function fresh(dir, adopted = true) {
  const d = openDatabase(dir);
  runMigrations(d, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  if (adopted) d.prepare('INSERT OR IGNORE INTO app_state(key,value,updated_at) VALUES(?,?,?)').run('git_adopted_at', new Date().toISOString(), Date.now());
  d.exec('PRAGMA busy_timeout = 5000');
  return d;
}

try {
  db = fresh(scratch);
  const row = (sql, ...a) => db.prepare(sql).get(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  const now = Date.now();
  const person = (email, role) => {
    const id = Number(run('INSERT INTO users(email,name,role,access,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)', email, 'Synthetic ' + role, role === 'admin' ? 'admin' : 'editor', role === 'contributor' ? 'contributor' : 'full', 'active', now, now).lastInsertRowid);
    const token = randomBytes(32).toString('base64url');
    run('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)', createHash('sha256').update(token).digest('hex'), id, now, now, now + 3600_000);
    return { id, cookie: `__Host-imc_session=${token}` };
  };
  const admin = person('unknown-admin@example.invalid', 'admin');
  const contributor = person('unknown-contributor@example.invalid', 'contributor');
  await start(scratch);
  const req = (url, { method = 'GET', form, as = admin, headers = {}, body } = {}) => {
    let data = body;
    if (form) { data = new FormData(); for (const [k, v] of Object.entries(form)) for (const x of Array.isArray(v) ? v : [v]) data.append(k, String(x)); }
    return fetch(BASE + url, { method: form || body ? 'POST' : method, headers: { Origin: BASE, ...(as ? { Cookie: as.cookie } : {}), ...headers }, ...(data ? { body: data } : {}), redirect: 'manual' });
  };
  const draftRow = (id) => row('SELECT * FROM drafts WHERE id=?', id);
  const newDraft = async () => Number((await req('/api/admin/drafts/new', { form: {} })).headers.get('location').split('/').pop());
  const fields = (id, title, blocks, body) => ({ version: draftRow(id).updated_at, title, author: 'Synthetic Editor', section: 'news', area: 'conference', date: today, body, photoLayout: 'one', ...(blocks ? { storyBlocks: JSON.stringify(blocks) } : {}) });
  const text = (words) => [{ id: 'm1', type: 'text', text: words }];
  async function make(title, words) {
    const id = await newDraft();
    const r = await req(`/api/admin/drafts/${id}/save`, { form: fields(id, title, text(words), words) });
    assert.equal(r.status, 200, await r.text());
    return id;
  }
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5XcAAAAASUVORK5CYII=', 'base64');
  const OTHER_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  async function addPhotos(id) {
    const form = new FormData(); form.set('version', String(draftRow(id).updated_at)); form.set('op', 'upload');
    for (const [n, bytes] of [['a', PNG], ['b', OTHER_PNG]]) form.append('photos', new Blob([bytes], { type: 'image/png' }), `synthetic-${n}.png`);
    assert.equal((await req(`/api/admin/drafts/${id}/photos`, { body: form })).status, 303);
  }
  const publish = (id, extra = {}) => req(`/api/admin/drafts/${id}/publish`, { form: { version: draftRow(id).updated_at, ...extra } });
  async function live(title, words) {
    const id = await make(title, words);
    await addPhotos(id);
    assert.equal((await publish(id)).status, 303);
    return { id, slug: draftRow(id).slug, title };
  }
  // A newer version's module, bad JSON and a wrong shape, written straight into the database with the projection as body.
  const BAD = {
    unknown: JSON.stringify([{ id: 'x1', type: 'hologram', beams: ['<b>newer</b>'] }]),
    badjson: '[{"id":"x1","type":"text",',
    shape: JSON.stringify({ modules: 'not a list' }),
  };
  const BODY = (name) => `Readable ${name} story text kept in the Markdown copy, with &lt;script>alert(1)&lt;/script> typed in it.\n\n{{photo 99}}\n\n## A projected heading\n\n- A projected point`;
  // The tables have CHECK(json_valid(story_blocks)); switching it off stands in for a damaged file.
  db.exec('PRAGMA ignore_check_constraints = ON');
  // A newer version's write also stamps updated_at, so the search index is rebuilt from the body it stored.
  const spoil = (table, id, name) => run(`UPDATE ${table} SET story_blocks = ?, body = ?${table === 'stories' ? ', rev = rev + 1, updated_at = updated_at + 1' : ''} WHERE id = ?`, BAD[name], BODY(name), id);
  const good = await live('Synthetic untouched story', 'An ordinary synthetic story that must stay exactly as it is, whatever happens to the others.');
  const stories = {};
  for (const name of Object.keys(BAD)) {
    const s = await live(`Synthetic ${name} story`, `Original ${name} module text, long enough for a synthetic story to publish.`);
    s.storyId = row('SELECT id FROM stories WHERE slug=?', s.slug).id;
    spoil('stories', s.storyId, name);
    spoil('drafts', s.id, name);
    stories[name] = s;
  }
  const storyBytes = (s) => { const r = row('SELECT story_blocks, body FROM stories WHERE slug=?', s.slug); return `${r.story_blocks}\n${r.body}`; };
  const draftBytes = (id) => { const r = draftRow(id); return `${r.story_blocks}\n${r.body}`; };
  const files = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }) : []).filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name)).sort().map((f) => `${path.relative(scratch, f)}:${createHash('sha256').update(fs.readFileSync(f)).digest('hex')}`);
  const photoRows = (s) => JSON.stringify([db.prepare('SELECT * FROM story_photos WHERE story_id=? ORDER BY position').all(s.storyId), db.prepare('SELECT * FROM draft_photos WHERE draft_id=? ORDER BY position, id').all(s.id)]);
  const photoFiles = (s) => JSON.stringify([files(path.join(scratch, 'media', 'stories', s.slug)), files(path.join(scratch, 'uploads', String(s.id)))]);
  check('each story starts with two photos, in rows and on disk', Object.values(stories).every((s) => db.prepare('SELECT COUNT(*) n FROM story_photos WHERE story_id=?').get(s.storyId).n === 2 && files(path.join(scratch, 'media', 'stories', s.slug)).length === 2));
  const snapshot = new Map(Object.values(stories).flatMap((s) => [[`story ${s.slug}`, () => storyBytes(s)], [`draft ${s.id}`, () => draftBytes(s.id)], [`photo rows of ${s.slug}`, () => photoRows(s)], [`photo files of ${s.slug}`, () => photoFiles(s)]]).map(([k, f]) => [k, [f, f()]]));
  const unchanged = (label) => { for (const [key, [read, before]] of snapshot) assert.equal(read(), before, `${label}: ${key} changed`); checks++; console.log(`PASS stored modules, text, photo rows and files are unchanged after ${label}`); };

  // ---- public side ----
  const get = async (url, headers) => { const r = await fetch(BASE + url, headers ? { headers } : {}); return { status: r.status, text: await r.text() }; };
  for (const [name, s] of Object.entries(stories)) {
    const page = await get(`/stories/${s.slug}/`);
    const article = page.text.slice(page.text.indexOf('id="article-body"'), page.text.indexOf('</article>'));
    check(`${name}: the story page shows its Markdown text`, page.status === 200 && article.includes(`Readable ${name} story text`) && article.includes('A projected heading') && article.includes('A projected point'), String(page.status));
    check(`${name}: typed markup stays text, escaped once, and a bad photo marker shows nothing`, !/<script>alert/.test(article) && article.includes('&lt;script') && !article.includes('&amp;lt;') && !article.includes('photo 99'));
  }
  for (const url of ['/', '/news/', '/news/conference/', `/stories/${good.slug}/`, '/stories.json', '/rss.xml']) {
    const r = await get(url);
    check(`${url} answers 200`, r.status === 200, String(r.status));
  }
  const feed = JSON.parse((await get('/stories.json')).text);
  check('stories.json keeps every story, without modules it cannot read', feed.version === 1 && Object.values(stories).every((s) => { const f = feed.stories.find((x) => x.title === s.title); return f && !f.storyBlocks; }) && feed.stories.some((x) => x.title === good.title && x.storyBlocks));
  for (const [name, s] of Object.entries(stories)) {
    let search;
    for (let i = 0; i < 50; i++) { // the first search repairs the stale index rows
      search = JSON.parse((await get('/api/search?q=' + encodeURIComponent(`Readable ${name}`))).text);
      if (search.ok !== false) break;
      await delay(100);
    }
    check(`${name}: search finds the unreadable story by its Markdown text`, search.ok !== false && JSON.stringify(search).includes(`/stories/${s.slug}/`), JSON.stringify(search).slice(0, 300));
  }
  const studioList = await get('/api/stories', { Authorization: `Bearer ${PUBLISH}` });
  check('the Studio list answers', studioList.status === 200, String(studioList.status));
  const reported = logs.join('').split('\n').filter((l) => l.includes("modules can't be read"));
  check('one log line per unreadable story, with the id only', reported.length === 3 && reported.every((l) => /^\[stories\] story \d+: /.test(l.trim()) && !/Synthetic|Readable|hologram/.test(l)), reported.join(' / '));
  unchanged('reading the public site');

  if (process.env.PUBLIC_ONLY !== '1') {
    // ---- dashboard reading ----
    const first = stories.unknown;
    for (const url of ['/admin', '/admin/published', '/admin/announcements', '/admin/events']) check(`${url} keeps working`, (await req(url)).status === 200);
    for (const [name, s] of Object.entries(stories)) {
      const r = await req(`/admin/drafts/${s.id}`);
      const html = await r.text();
      check(`${name}: the editor says the story cannot be edited here, with no builder`, r.status === 200 && html.includes('id="modules-newer"') && !html.includes('id="module-outline"') && !html.includes('id="draft-form"'), String(r.status));
    }
    check('a person who may not open the draft still gets a plain 404', (await req(`/admin/drafts/${first.id}`, { as: contributor })).status === 404);
    // Layouts: unreadable ones are left out, never deleted.
    check('a readable layout saves', (await req('/api/admin/layouts', { form: { op: 'save', name: 'Readable', blocks: JSON.stringify(text('x')) } })).status === 201);
    run('INSERT INTO editor_layouts(user_id,name,blocks,created_at) VALUES(?,?,?,?)', admin.id, 'Newer', BAD.unknown, now);
    const layouts = await (await req('/api/admin/layouts')).json();
    check('layouts list the readable ones only and keep the other', layouts.ok && layouts.layouts.map((l) => l.name).join() === 'Readable' && row("SELECT blocks FROM editor_layouts WHERE name='Newer'").blocks === BAD.unknown);

    // ---- live story: every way of reopening or editing it ----
    for (const [name, s] of Object.entries(stories)) {
      const r = await req('/api/admin/stories/edit', { form: { slug: s.slug } });
      check(`${name}: editing the live story goes to the notice page or refuses`, r.status === 303 && /modules_newer|\/admin\/drafts\//.test(r.headers.get('location')), r.headers.get('location'));
    }
    let r = await req('/admin/bulk', { form: { action: 'editstory', step: 'run', slug: first.slug, tick_featured: 'on', e_featured: 'on' } });
    check('bulk edit of the live story is refused with a clear message', (await r.text()).includes('newer version of the site'));
    const agent = async (url, body) => { const res = await fetch(BASE + url, { method: 'POST', headers: { Authorization: `Bearer ${AGENT}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, data: await res.json() }; };
    let a = await agent('/api/agent/stories/reopen', { slug: first.slug, requestId: 'unknown-reopen-closed', changes: { title: 'Synthetic renamed' } });
    check('the agent cannot reopen it (closed linked draft)', a.status === 409 && a.data.error === 'modules_newer', JSON.stringify(a.data));
    // The same without a linked draft, so the story itself is what gets read.
    const alone = stories.shape;
    const slugBefore = draftRow(alone.id).slug;
    run('UPDATE drafts SET slug = NULL WHERE id = ?', alone.id);
    a = await agent('/api/agent/stories/reopen', { slug: alone.slug, requestId: 'unknown-reopen-story', changes: { title: 'Synthetic renamed' } });
    check('the agent cannot reopen it (story only)', a.status === 409 && a.data.error === 'modules_newer', JSON.stringify(a.data));
    r = await req('/api/admin/stories/edit', { form: { slug: alone.slug } });
    check('a person cannot reopen it from the story either', r.status === 303 && r.headers.get('location').includes('e=modules_newer'), r.headers.get('location'));
    run('UPDATE drafts SET slug = ? WHERE id = ?', slugBefore, alone.id);
    const studio = (title) => fetch(BASE + '/api/publish', { method: 'POST', headers: { Authorization: `Bearer ${PUBLISH}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ newsletter: { name: 'Synthetic', issueDate: today }, stories: [{ ref: 'z', title, section: 'news', area: 'conference', author: 'Studio Author', body: 'Studio replacement text, plain and synthetic.' }] }) });
    for (const [name, s] of Object.entries(stories)) {
      const res = await studio(s.title);
      const data = await res.json();
      check(`${name}: Studio cannot publish over it`, res.status === 400 && data.ref === 'z' && /newer version/.test(data.error), `${res.status} ${JSON.stringify(data)} ${s.slug}`);
    }
    // Readable draft, unreadable story and the other way round.
    const draftOnly = row('SELECT story_blocks, body, status FROM drafts WHERE id=?', first.id);
    run("UPDATE drafts SET story_blocks = '[]' WHERE id = ?", first.id);
    let res = await studio(first.title);
    check('Studio is refused when only the story is unreadable', res.status === 400 && draftRow(first.id).story_blocks === '[]', String(res.status));
    run("UPDATE drafts SET status = 'in_review' WHERE id = ?", first.id);
    r = await publish(first.id);
    check('"Publish changes" cannot replace an unreadable live story', r.headers.get('location').includes('e=modules_newer') && draftRow(first.id).status === 'in_review', r.headers.get('location'));
    run('UPDATE drafts SET story_blocks = ?, status = ? WHERE id = ?', draftOnly.story_blocks, draftOnly.status, first.id);
    unchanged('edit, bulk edit, agent reopen, Studio publish and publish changes');

    // Unpublish still works, and only flips the status.
    r = await req('/api/admin/stories/unpublish', { form: { slug: first.slug } });
    check('unpublish works', r.status === 303 && row('SELECT status FROM stories WHERE slug=?', first.slug).status === 'unpublished' && (await get(`/stories/${first.slug}/`)).status === 404, r.headers.get('location'));
    unchanged('unpublish');

    // ---- the unpublished draft is open again: every write ----
    const d = first.id;
    const version = () => draftRow(d).updated_at;
    const refused = async (label, response) => {
      const where = response.headers.get('location') ?? '';
      const answer = where || (await response.text());
      check(`${label} is refused`, where ? where.includes('e=modules_newer') : response.status >= 400 && /newer version/.test(answer), `${response.status} ${answer.slice(0, 200)}`);
    };
    await refused('save', await req(`/api/admin/drafts/${d}/save`, { form: fields(d, 'Overwritten', text('Replacement words'), 'Replacement words') }));
    await refused('save without modules', await req(`/api/admin/drafts/${d}/save`, { form: fields(d, 'Overwritten', null, 'Replacement words') }));
    await refused('publish', await publish(d));
    await refused('schedule', await req(`/api/admin/drafts/${d}/schedule`, { form: { version: version(), publish_at: `${new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10)}T10:00` } }));
    const upload = new FormData(); upload.set('version', String(version())); upload.set('op', 'upload'); upload.set('photos', new Blob([PNG], { type: 'image/png' }), 'synthetic.png');
    await refused('a photo upload', await req(`/api/admin/drafts/${d}/photos`, { body: upload }));
    const [lead, second] = db.prepare('SELECT id FROM draft_photos WHERE draft_id=? ORDER BY position, id').all(d).map((p) => p.id);
    for (const [label, op, extra] of [['a photo delete', `delete:${lead}`], ['a photo move', `move:${second}`, { to: 1 }], ['moving a photo up', `up:${second}`], ['moving a photo down', `down:${lead}`], ['making a photo the lead', `lead:${second}`]]) {
      await refused(label, await req(`/api/admin/drafts/${d}/photos`, { form: { version: version(), op, ...extra } }));
    }
    const replacement = new FormData(); replacement.set('version', String(version())); replacement.set('op', `replace:${lead}`); replacement.set(`replacement_${lead}`, new Blob([Buffer.concat([PNG, Buffer.from('c')])], { type: 'image/png' }), 'synthetic-c.png');
    await refused('replacing a photo', await req(`/api/admin/drafts/${d}/photos`, { body: replacement }));
    const revision = row('SELECT id FROM draft_revisions WHERE draft_id=? ORDER BY id DESC', d).id;
    await refused('restoring a revision', await req(`/api/admin/drafts/${d}/revisions`, { form: { version: version(), revisionId: revision } }));
    r = await req('/admin/bulk', { form: { action: 'publish', step: 'run', id: d, [`v_${d}`]: version() } });
    check('bulk publish is refused', (await r.text()).includes('newer version of the site'));
    r = await req('/admin/bulk', { form: { action: 'edit', step: 'run', id: d, [`v_${d}`]: version(), tick_featured: 'on', e_featured: 'on' } });
    check('bulk edit of the draft is refused', (await r.text()).includes('newer version of the site'));
    run('UPDATE drafts SET publish_at = ?, publish_at_by = ? WHERE id = ?', Date.now() - 1000, admin.id, d);
    for (let i = 0; i < 50 && !draftRow(d).publish_error; i++) await delay(100);
    check('a scheduled publish records the refusal and publishes nothing', draftRow(d).publish_error === 'modules_newer' && row('SELECT status FROM stories WHERE slug=?', first.slug).status === 'unpublished', draftRow(d).publish_error);
    const failures = () => row("SELECT COUNT(*) n FROM audit_log WHERE action='draft.schedule_failed' AND target=?", `draft:${d}`).n;
    for (let n = 0; n < 4; n++) { // let the next try come at once, more often than the three-failure limit
      run('UPDATE drafts SET publish_claimed_at = 1 WHERE id = ?', d);
      for (let i = 0; i < 50 && draftRow(d).publish_claimed_at === 1; i++) await delay(100);
      assert.ok(draftRow(d).publish_claimed_at > 1, 'retried');
    }
    check('retries are not counted toward the three tries, keep the schedule and are audited once', draftRow(d).publish_fail_count === 0 && draftRow(d).publish_at !== null && failures() === 1, `${draftRow(d).publish_fail_count} ${failures()}`);
    const later = await make('Synthetic scheduled across a rollback', 'A synthetic scheduled story that waits out a rollback and then publishes.');
    const readable = draftRow(later).story_blocks, words = draftRow(later).body;
    spoil('drafts', later, 'unknown');
    run('UPDATE drafts SET publish_at = ?, publish_at_by = ? WHERE id = ?', Date.now() - 1000, admin.id, later);
    for (let i = 0; i < 50 && !draftRow(later).publish_error; i++) await delay(100);
    await delay(700);
    check('it waits while unreadable', draftRow(later).status === 'in_review' && draftRow(later).publish_claimed_at !== null && draftRow(later).publish_fail_count === 0);
    const inbox = await (await req('/admin?status=scheduled')).text();
    check('the drafts list says it is waiting, not failed', inbox.includes('Waiting for a site update') && !inbox.includes('Scheduled publish failed') && !inbox.includes('Was set for'));
    run('UPDATE drafts SET story_blocks = ?, body = ?, publish_claimed_at = ? WHERE id = ?', readable, words, Date.now() - 6 * 60_000, later); // updated site, five minutes on
    for (let i = 0; i < 50 && draftRow(later).status !== 'published'; i++) await delay(100);
    check('and publishes by itself after the update', draftRow(later).status === 'published' && draftRow(later).publish_error === null, draftRow(later).publish_error);
    r = await req(`/api/admin/drafts/${d}/reject`, { form: { version: version(), note: 'Synthetic' } });
    check('rejecting it works', draftRow(d).status === 'rejected', r.headers.get('location'));
    r = await req(`/api/admin/drafts/${d}/restore`, { form: { version: version() } });
    check('restoring a rejected draft works', draftRow(d).status === 'in_review', r.headers.get('location'));
    unchanged('every draft write, refused or allowed');

    // An agent draft that an editor has not touched cannot be overwritten by the agent either.
    const sent = { sourceUrl: 'https://example.invalid/unknown', title: 'Synthetic agent draft', body: 'A synthetic agent body that is long enough to pass the lower limit of fifty characters.' };
    a = await agent('/api/agent/stories', sent);
    const agentId = a.data.id;
    spoil('drafts', agentId, 'unknown');
    const agentBytes = draftBytes(agentId);
    a = await agent('/api/agent/stories', { ...sent, body: sent.body + ' Changed.' });
    check('the agent cannot update an unreadable draft', a.status === 409 && a.data.error === 'modules_newer' && draftBytes(agentId) === agentBytes, JSON.stringify(a.data));

    // A readable draft whose history holds a newer version's module.
    const hist = await make('Synthetic history', 'A synthetic draft with history, long enough to be real text.');
    await req(`/api/admin/drafts/${hist}/save`, { form: fields(hist, 'Synthetic history, changed', text('Changed words'), 'Changed words') });
    const rev = row('SELECT id, payload FROM draft_revisions WHERE draft_id=? ORDER BY id DESC', hist);
    const payload = JSON.parse(rev.payload); payload.fields.storyBlocks = JSON.parse(BAD.unknown);
    run('UPDATE draft_revisions SET payload=? WHERE id=?', JSON.stringify(payload), rev.id);
    const before = draftBytes(hist);
    r = await req(`/api/admin/drafts/${hist}/revisions`, { form: { version: draftRow(hist).updated_at, revisionId: rev.id } });
    check('a saved version with newer modules cannot be restored', r.status >= 400 && /saved version uses modules from a newer/.test(await r.text()) && draftBytes(hist) === before && row('SELECT payload FROM draft_revisions WHERE id=?', rev.id).payload === JSON.stringify(payload));

    // The live story is readable but its closed linked draft is not.
    const linked = await live('Synthetic readable story, unreadable draft', 'A synthetic story whose linked draft was written by a newer version of the site.');
    const original = { blocks: draftRow(linked.id).story_blocks, body: draftRow(linked.id).body };
    spoil('drafts', linked.id, 'unknown');
    const receipts = () => row('SELECT COUNT(*) n FROM agent_reopens').n;
    const state = () => JSON.stringify([draftRow(linked.id), row('SELECT * FROM stories WHERE slug=?', linked.slug), db.prepare('SELECT * FROM draft_photos WHERE draft_id=?').all(linked.id), files(path.join(scratch, 'uploads', String(linked.id)))]);
    const stateBefore = state(), receiptsBefore = receipts();
    const again = { slug: linked.slug, requestId: 'unknown-reopen-linked', changes: { title: 'Synthetic renamed' }, photos: [{ data: `data:image/png;base64,${PNG.toString('base64')}`, alt: 'Synthetic' }] };
    a = await agent('/api/agent/stories/reopen', again);
    check('agent reopen with only the linked draft unreadable is 409 modules_newer, with nothing changed and no receipt', a.status === 409 && a.data.error === 'modules_newer' && a.data.reason === 'modules_newer' && state() === stateBefore && receipts() === receiptsBefore, `${a.status} ${JSON.stringify(a.data)}`);
    r = await req('/api/admin/stories/edit', { form: { slug: linked.slug } });
    check('a person editing that story is refused or sent to the notice page, with nothing changed', /modules_newer|\/admin\/drafts\//.test(r.headers.get('location')) && state() === stateBefore, r.headers.get('location'));
    run('UPDATE drafts SET story_blocks = ?, body = ? WHERE id = ?', original.blocks, original.body, linked.id);
    a = await agent('/api/agent/stories/reopen', again);
    check('the identical request succeeds once the draft is readable', a.status === 201 && receipts() === receiptsBefore + 1, JSON.stringify(a.data));

    // ---- the notice page: status and the actions that still work, per person ----
    const editor = person('unknown-editor@example.invalid', 'editor');
    const formsIn = (html) => Object.fromEntries([...html.matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/g)].map((m) => {
      const attr = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
      const values = {};
      for (const input of m[2].matchAll(/<input([^>]*)>/g)) if (attr(input[1], 'name')) values[attr(input[1], 'name')] = attr(input[1], 'value') ?? '';
      for (const area of m[2].matchAll(/<textarea([^>]*)>/g)) values[attr(area[1], 'name')] = 'Synthetic reason';
      return [attr(m[1], 'id'), { action: attr(m[1], 'action'), method: attr(m[1], 'method'), values }];
    }).filter(([id]) => ['restore-form', 'unschedule-form', 'reject-form'].includes(id)));
    const owned = async (state_) => {
      const id = Number((await req('/api/admin/drafts/new', { form: {}, as: contributor })).headers.get('location').split('/').pop());
      spoil('drafts', id, 'unknown');
      run("UPDATE drafts SET title = ?, submitter_email = 'private-submitter@example.invalid', submitter_name = 'Private Synthetic' WHERE id = ?", `Synthetic ${state_}`, id);
      if (state_ === 'new') run("UPDATE drafts SET status = 'new' WHERE id = ?", id);
      if (state_ === 'scheduled') run('UPDATE drafts SET publish_at = ?, publish_at_by = ? WHERE id = ?', Date.now() + 30 * 86400_000, admin.id, id);
      if (state_ === 'stopped') run("UPDATE drafts SET publish_at = ?, publish_at_by = ?, publish_fail_count = 3, publish_error = 'publish_failed' WHERE id = ?", Date.now() - 1000, admin.id, id);
      if (state_ === 'rejected') run("UPDATE drafts SET status = 'rejected', reject_note = 'Editor only synthetic note', rejected_at = ? WHERE id = ?", Date.now(), id);
      return id;
    };
    const expected = { new: ['reject-form'], scheduled: ['reject-form', 'unschedule-form'], stopped: ['reject-form', 'unschedule-form'], rejected: ['restore-form'] };
    const statusText = { new: 'New', scheduled: 'Scheduled for ', stopped: 'Schedule stopped', rejected: 'Rejected' };
    const page = async (id, as) => { const res = await req(`/admin/drafts/${id}`, { as }); return { status: res.status, html: await res.text() }; };
    for (const name of Object.keys(expected)) {
      const id = await owned(name);
      const kept = draftBytes(id);
      let seen = await page(id, editor);
      const status = /id="draft-status"[^>]*>Status: <strong[^>]*>([^<]*)</.exec(seen.html)?.[1] ?? '';
      check(`${name}, as an Editor: status, and exactly the forms that apply`, seen.status === 200 && seen.html.includes('id="modules-newer"') && status.startsWith(statusText[name]) && Object.keys(formsIn(seen.html)).sort().join() === expected[name].join(), `${seen.status} ${status} ${Object.keys(formsIn(seen.html))}`);
      if (name === 'scheduled' || name === 'stopped') check(`${name}: the schedule time${name === 'stopped' ? ' and why it stopped' : ''} are shown`, /id="scheduled-for"[\s\S]*?<time datetime=/.test(seen.html) && (name !== 'stopped' || seen.html.includes('has stopped')));
      if (name === 'rejected') check('rejected: the note and the 30-day photo warning are shown', seen.html.includes('Editor only synthetic note') && seen.html.includes('Photos are kept for 30 days'));
      const mine = await page(id, contributor);
      check(`${name}, as the Contributor who owns it: no actions, no reject note, no submitter details`, mine.status === 200 && mine.html.includes('id="modules-newer"') && Object.keys(formsIn(mine.html)).length === 0 && !/Editor only synthetic note|private-submitter|Private Synthetic|has stopped/.test(mine.html), `${mine.status} ${Object.keys(formsIn(mine.html))}`);
      for (const formId of expected[name]) {
        seen = await page(id, editor);
        const f = formsIn(seen.html)[formId];
        if (!f) continue;
        const res = await req(f.action, { form: f.values, as: editor });
        const now_ = draftRow(id);
        const done = { 'unschedule-form': now_.publish_at === null && now_.status === 'in_review', 'reject-form': now_.status === 'rejected' && now_.reject_note === 'Synthetic reason', 'restore-form': now_.status === 'in_review' }[formId];
        check(`${name}: posting ${formId} as rendered works and leaves the modules`, f.method === 'post' && res.status === 303 && done && draftBytes(id) === kept, `${res.status} ${res.headers.get('location')}`);
        if (formId === 'reject-form' && expected[name].includes('unschedule-form')) run("UPDATE drafts SET status = 'in_review', publish_at = ?, publish_at_by = ? WHERE id = ?", Date.now() + 30 * 86400_000, admin.id, id);
      }
    }

    // ---- import script, even with --force ----
    const dir = path.join(scratch, 'import');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, `${stories.badjson.slug}.md`), `---\ntitle: Replaced by import\nsection: news\narea: conference\nauthor: Synthetic\ndate: ${today}\n---\nReplacement text from a file.\n`);
    const out = execFileSync(process.execPath, ['scripts/import-git-stories.mjs', '--dir', dir, '--apply', '--force'], { cwd: ROOT, env: env(scratch), encoding: 'utf8' });
    check('the import script leaves the story alone', /skip .*newer version/.test(out), out);
    unchanged('the import script with --force');
    await stop();

    // ---- one-time adoption over an unreadable row ----
    const other = path.join(scratch, 'adopt');
    const file = fs.readdirSync(path.join(ROOT, 'src/content/stories')).filter((f) => f.endsWith('.md')).sort()[0];
    if (file) {
      const slug = file.slice(0, -3);
      const d2 = fresh(other, false);
      d2.prepare("INSERT INTO stories(slug,title,section,author,date,photos,photo_alts,body,story_blocks,status,source,published_at,updated_at) VALUES(?,'Synthetic newer row','news','Synthetic','2026-01-01','[]','[]',?,?,'live','git',1,1)").run(slug, BODY('unknown'), BAD.unknown);
      await start(other);
      for (let i = 0; i < 100 && !d2.prepare("SELECT 1 FROM app_state WHERE key='git_adopted_at'").get(); i++) { await fetch(BASE + '/stories.json'); await delay(200); }
      const kept = d2.prepare('SELECT story_blocks, body, title FROM stories WHERE slug=?').get(slug);
      check('adoption finishes and leaves the unreadable row alone', !!d2.prepare("SELECT 1 FROM app_state WHERE key='git_adopted_at'").get() && kept.story_blocks === BAD.unknown && kept.body === BODY('unknown') && kept.title === 'Synthetic newer row');
      d2.close();
    }
  }
  console.log(`\n${checks} checks passed`);
} catch (error) {
  console.error(error);
  console.error(logs.join('').slice(-3000));
  process.exitCode = 1;
} finally {
  if (server) await stop();
  try { db?.close(); } catch { /* closed */ }
  fs.rmSync(scratch, { recursive: true, force: true });
}
