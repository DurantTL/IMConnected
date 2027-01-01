#!/usr/bin/env node
// Issue #271: stories in more than one language. The BUILT server on a throwaway DATA_DIR with synthetic stories only.
// (1) The database of the release before is upgraded and, with the feature off, every page is byte for byte that release's
// (BASE_ROOT=<its built checkout>), (2) the settings screen, (3) versions in the editor, (4) a machine translation can't be
// published by any path, races included, (5) the AI agent, (6) readers: switch, page language, lists, language pages,
// feeds, search, sitemap, (7) rollback (OLD_ROOT=<the built release before>), (8) 20,000 stories, (9) a browser.
//   npm run build && node scripts/test-languages.mjs     # from the repo root; PORT (default 25600)
// SHOTS=<folder> saves screenshots. PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1, AXE_JS. SKIP_BIG=1.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { withoutEntranceScript } from './without-entrance-script.mjs';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 25600);
const BASE = `http://localhost:${PORT}`;
const BASE_ROOT = process.env.BASE_ROOT ? path.resolve(process.env.BASE_ROOT) : '';
const OLD_ROOT = process.env.OLD_ROOT ? path.resolve(process.env.OLD_ROOT) : '';
const SHOTS = process.env.SHOTS || '';
const AGENT = 'made-up-agent-token-' + 'l'.repeat(24);
const PUBLISH = 'made-up-publish-token-' + 'l'.repeat(24);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-languages-'));
let passes = 0, fails = 0, server, browser;
const HOLD = path.join(dataDir, 'hold-publish');
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const withDb = (fn) => { const d = openDatabase(dataDir); try { return fn(d); } finally { d.close(); } };
const q = (sql, ...a) => withDb((d) => d.prepare(sql).all(...a));
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => withDb((d) => d.prepare(sql).run(...a));

async function start(dir = ROOT) {
  server = spawn(process.execPath, [path.join(dir, 'dist/server/entry.mjs')], {
    cwd: dir,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, STORY_SYNC_TEST: '1', PUBLISH_TEST_HOLD_FILE: HOLD, AUTH_SECRET: 'synthetic-languages-' + 's'.repeat(40), AGENT_API_TOKEN: AGENT, PUBLISH_TOKEN: PUBLISH, PUBLISH_ORIGINS: BASE, RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', NO_PROXY: 'localhost,127.0.0.1', SCHEDULE_CHECK_MS: '300', SCHEDULE_START_DELAY_MS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { const r = await fetch(BASE + '/admin/login'); await r.text(); if (r.status === 200) return; } catch { /* starting */ } await sleep(100); }
  throw new Error('the server did not start: ' + logs.join('').slice(-2000));
}
process.on('uncaughtException', (e) => { console.log(logs.join('').slice(-3000)); console.log(e.message); server?.kill(); process.exit(1); });
async function stop() {
  if (!server || server.exitCode !== null) return;
  const gone = new Promise((r) => server.once('exit', r));
  server.kill();
  await gone;
}
const restart = async () => { await stop(); await start(); };

const PEOPLE = {};
function person(d, name, { admin = false, access = 'contributor', role = 'editor' } = {}) {
  const now = Date.now();
  const id = Number(d.prepare("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)").run(`lang-${name}@synthetic.invalid`, `Synthetic ${name}`, admin ? 'admin' : role, access, now, now, now).lastInsertRowid);
  const t = randomBytes(32).toString('base64url');
  d.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)').run(createHash('sha256').update(t).digest('hex'), id, now, now, now + 6 * 86400000, now);
  PEOPLE[name] = { id, cookie: `__Host-imc_session=${t}` };
}
async function req(who, method, url, fields, headers = {}) {
  const h = { ...headers };
  if (who) h.Cookie = PEOPLE[who].cookie;
  if (method !== 'GET') h.Origin = BASE;
  let body;
  if (typeof fields === 'string') body = fields;
  else if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  return { status: res.status, loc: res.headers.get('location') ?? '', headers: res.headers, text: await res.text() };
}
const get = (url, who = null) => req(who, 'GET', url);
const agent = async (url, json) => {
  const r = await req(null, json ? 'POST' : 'GET', url, json ? JSON.stringify(json) : undefined, { Authorization: `Bearer ${AGENT}`, 'Content-Type': 'application/json' });
  let data = {};
  try { data = JSON.parse(r.text); } catch { /* not JSON */ }
  return { ...r, data };
};

const draft = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const story = (slug) => one('SELECT * FROM stories WHERE slug = ?', slug);
const BODY = 'Synthetic body text for a story in more than one language, long enough to be published here today without trouble.';
let serial = 0;
function addDraft(title, over = {}) {
  const now = Date.now() + ++serial;
  return Number(run("INSERT INTO drafts (status, source, title, dek, section, area, author, date, body, created_at, updated_at, review_state, language, translation_set, machine_translated, created_by) VALUES ('new', 'editor', ?, 'Synthetic summary.', 'news', 'churches', 'Synthetic Author', '2026-10-01', ?, ?, ?, 'draft', ?, ?, ?, ?)",
    title, over.body ?? BODY, now, now, over.language ?? null, over.set ?? null, over.machine ? 1 : 0, over.by ? PEOPLE[over.by].id : null).lastInsertRowid);
}
const fields = (id, over = {}) => { const d = draft(id); return { version: String(d.updated_at), title: d.title, dek: d.dek, section: d.section, area: d.area, author: d.author, date: d.date, body: d.body, ...over }; };
const save = (who, id, over) => req(who, 'POST', `/api/admin/drafts/${id}/save`, fields(id, over), { Accept: 'application/json' });
const publish = (who, id) => req(who, 'POST', `/api/admin/drafts/${id}/publish`, { version: String(draft(id).updated_at), page_user: String(PEOPLE[who].id) });
const op = (who, id, name, extra = {}) => req(who, 'POST', `/api/admin/drafts/${id}/translation`, { version: String(draft(id).updated_at), page_user: String(PEOPLE[who].id), op: name, ...extra });
const feature = (...on) => run('INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1', JSON.stringify({ on }));

// ================= the release before =================
const now = Date.now() - 10_000_000;
let tick = 0;
const INSERT = "INSERT INTO stories (slug, title, dek, section, area, author, date, body, status, source, published_at, updated_at, draft, featured) VALUES (?, ?, 'A made-up summary.', 'news', 'churches', 'Jordan Avery', ?, 'A made-up paragraph about a made-up day.', 'live', 'editor', ?, ?, 0, 0)";
const addStory = (d, slug, title, date) => d.prepare(INSERT).run(slug, title, date, now + tick, now + tick++);
function seed() {
  withDb((d) => {
    runMigrations(d, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')).filter((m) => m.name < '080'));
    d.prepare("INSERT INTO app_state(key,value,updated_at) VALUES('git_adopted_at','synthetic',?) ON CONFLICT DO NOTHING").run(now);
    person(d, 'admin', { admin: true, access: 'full' });
    person(d, 'editor', { access: 'full' });
    person(d, 'writer');
    person(d, 'news', { access: 'section' });
    d.prepare("INSERT INTO user_sections (user_id, section) VALUES (?, 'news')").run(PEOPLE.news.id);
    for (let i = 1; i <= 3; i++) addStory(d, `plain-${i}`, `Synthetic plain story ${i}`, `2026-09-0${i}`);
    addStory(d, 'harvest', 'Synthetic harvest supper', day(10));
    addStory(d, 'notice', 'Synthetic notice', '2026-09-11');
    d.prepare("UPDATE stories SET announcement = ?, rev = rev + 1 WHERE slug = 'notice'").run(JSON.stringify({ kind: 'event', eventDate: '2031-03-10', location: 'Hall', links: [] }));
  });
}

const PUBLIC = ['/', '/news/', '/news/churches/', '/stories/harvest/', '/stories/plain-1/', '/submit/', '/stories.json', '/rss.xml', '/sitemap.xml', '/api/navigation', '/announcements/', '/issues/', '/language/es/', '/language/', '/nothing/here/', '/api/search?q=harvest', '/search/'];
const snapshot = async () => {
  const out = {};
  for (const u of PUBLIC) {
    const r = await get(u);
    if (process.env.TRACE) console.log(u, r.status);
    let text = r.text.replace(/"generated": "[^"]*"/, '').replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, '');
    // The search page is built ahead of time and its script gained the label, so only its markup is compared.
    if (u === '/search/') text = text.replace(/<script[\s\S]*?<\/script>/g, '');
    out[u] = [r.status, r.loc, r.headers.get('cache-control') ?? '', text].join('\n');
  }
  return out;
};

async function upgradeAndOff() {
  section('upgrade, feature off');
  {
    // A custom role that runs people's accounts and held all an Editor does must still be able to give that role.
    const all = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-lang-roles-')), old = openDatabase(dir);
    runMigrations(old, all.filter((m) => m.name < '081'));
    for (const [id, manages, less] of [['whole', true, ''], ['copy', false, ''], ['less', true, 'media.manage']]) {
      old.prepare('INSERT INTO roles (id, name, created_at, updated_at) VALUES (?, ?, 1, 1)').run(id, `Synthetic ${id}`);
      old.prepare("INSERT INTO role_permissions SELECT ?, permission, scope FROM role_permissions WHERE role_id = 'editor' AND permission <> ?").run(id, less);
      if (manages) old.prepare("INSERT INTO role_permissions VALUES (?, 'people.manage', 'all')").run(id);
    }
    runMigrations(old, all);
    const got = old.prepare("SELECT role_id r FROM role_permissions WHERE permission = 'translation.check' ORDER BY 1").all().map((r) => r.r).join();
    old.close(); fs.rmSync(dir, { recursive: true, force: true });
    check('081 gives the check to administrators, Editors and a role that could give the Editor role', got === 'admin,editor,whole', got);
  }
  let before;
  if (BASE_ROOT) {
    await start(BASE_ROOT);
    await get('/api/search?q=harvest'); await sleep(300);
    before = await snapshot();
    check('the release before answers the pages to compare', before['/'].startsWith('200') && before['/language/es/'].startsWith('404'));
    await stop();
  } else console.log('SKIP  comparison with the release before (set BASE_ROOT to its built checkout)');
  const was = JSON.stringify([q('SELECT slug, title, rev, updated_at FROM stories ORDER BY id'), q('SELECT id, email, role, role_id, access FROM users ORDER BY id')]);
  await start();
  check('081 is applied to a database of the release before', q("SELECT 1 FROM schema_migrations WHERE name = '081_languages.sql'").length === 1);
  check('...it changes no story or account', JSON.stringify([q('SELECT slug, title, rev, updated_at FROM stories ORDER BY id'), q('SELECT id, email, role, role_id, access FROM users ORDER BY id')]) === was);
  check('...marks nothing and offers nothing', !q("SELECT 1 FROM stories WHERE language <> '' OR translation_set <> ''").length && !q('SELECT 1 FROM language_settings').length);
  await get('/api/search?q=harvest'); await sleep(300);
  const after = await snapshot();
  // A script or stylesheet has its content in its file name, and those change with every release.
  const bare = (html) => withoutEntranceScript(html).replace(/(\/_astro\/[^"' )]*?)\.[A-Za-z0-9_-]{8}\.(js|css)/g, '$1.$2');
  if (before) {
    for (const u of PUBLIC) {
      if (process.env.DUMP) { fs.writeFileSync(`${process.env.DUMP}/${encodeURIComponent(u)}.a`, before[u].replaceAll('><', '>\n<')); fs.writeFileSync(`${process.env.DUMP}/${encodeURIComponent(u)}.b`, after[u].replaceAll('><', '>\n<')); }
      check(`off: ${u} is byte for byte the release before`, bare(after[u]) === bare(before[u]), `${after[u].length} ${before[u].length}`);
    }
  }
  check('off: the settings screen is not there', (await get('/admin/languages', 'admin')).status === 404);
  check('off: no language page', (await get('/language/en/')).status === 404);
  const id = addDraft('Synthetic draft while off');
  const editor = await get(`/admin/drafts/${id}`, 'admin');
  check('off: the editor says nothing about languages', editor.status === 200 && !editor.text.includes('translation-card') && !editor.text.includes('name="language"'));
  const sections = await agent('/api/agent/sections');
  check('off: the agent is offered no language', sections.status === 200 && !sections.text.includes('translationOf'));
  const sent = await agent('/api/agent/stories', { title: 'Synthetic agent story', body: BODY, section: 'news', area: 'churches', author: 'Synthetic Author', language: 'es' });
  check('off: the agent’s language is stored nowhere', !q('SELECT 1 FROM drafts WHERE language IS NOT NULL').length, `${sent.status} ${sent.text.slice(0, 120)}`);
}

async function settings() {
  section('settings');
  feature('languages');
  await sleep(1300);
  const v = () => String(one('SELECT version v FROM language_settings')?.v ?? 0);
  const post = (who, extra) => req(who, 'POST', '/admin/languages', [['version', v()], ['page_user', String(PEOPLE[who].id)], ...extra]);
  check('the screen is for administrators', (await get('/admin/languages', 'editor')).status === 403 && (await post('editor', [['main', 'es']])).status === 403);
  let r = await get('/admin/languages', 'admin');
  check('...it lists the fixed languages, each in its own name', r.status === 200 && ['Haitian Creole', 'Kinyarwanda', '<span lang="ko">', 'zh-Hant', 'Main language of the site'].every((s) => r.text.includes(s)) && r.text.includes('</html>'));
  r = await post('admin', [['main', 'en'], ['offered', 'es'], ['offered', 'fr']]);
  check('saved by a plain form post', r.status === 303 && r.loc.endsWith('n=saved'), `${r.status} ${r.loc} ${r.text.slice(0, 200)}`);
  check('...one row', JSON.parse(one('SELECT offered o FROM language_settings').o).join() === 'es,fr');
  const audit = one("SELECT detail FROM audit_log WHERE action = 'language.update' ORDER BY id DESC");
  check('...audited with field names', !!audit && audit.detail.includes('offered'), audit?.detail);
  r = await req('admin', 'POST', '/admin/languages', [['version', '0'], ['page_user', String(PEOPLE.admin.id)], ['main', 'fr']]);
  check('an old version is refused and nothing saved', r.status === 409 && one('SELECT main m FROM language_settings').m === 'en', `${r.status}`);
  r = await req('admin', 'POST', '/admin/languages', [['version', v()], ['page_user', String(PEOPLE.editor.id)], ['main', 'fr']]);
  check('another person’s page is refused', r.status === 409 && one('SELECT main m FROM language_settings').m === 'en');
  r = await post('admin', [['main', '<script>x</script>']]);
  check('an unknown language is refused, not echoed', r.status === 400 && !r.text.includes('<script>x</script>'), `${r.status}`);
}

const save2 = async (who, id, over) => { const r = await save(who, id, over); try { return { ...r, data: JSON.parse(r.text) }; } catch { return { ...r, data: {} }; } };

let enSlug = 'harvest', esSlug = '';
async function versions() {
  section('versions in the editor');
  // A live story published here, so it has a draft with photos to copy.
  const src = addDraft('Synthetic spring fair', { by: 'admin' });
  run('INSERT INTO draft_photos (draft_id, url, alt, caption, position, created_at) VALUES (?, ?, ?, ?, 0, 1)', src, 'https://example.invalid/fair.jpg', 'A made-up stall', 'A made-up caption');
  let r = await publish('admin', src);
  const slug = draft(src).slug;
  check('the source is published', !!slug, `${r.status} ${r.loc}`);
  r = await get(`/admin/drafts/${src}`, 'admin');
  check('a published draft offers its languages', r.status === 200 && r.text.includes('id="translation-card"'), `${r.status}`);
  const open = addDraft('Synthetic picnic plans', { by: 'admin' });
  run('INSERT INTO draft_photos (draft_id, url, alt, caption, position, created_at) VALUES (?, ?, ?, ?, 0, 1)', open, 'https://example.invalid/picnic.jpg', 'A made-up blanket', 'Made-up caption');
  r = await get(`/admin/drafts/${open}`, 'admin');
  check('the card: language, make a version', r.text.includes('name="language"') && r.text.includes('Make the version') && r.text.includes('<option value="es">Spanish</option>') && !r.text.includes('<option value="de">'));
  r = await op('admin', open, 'make', { new_language: 'es' });
  const made = Number(r.loc.match(/drafts\/(\d+)/)?.[1] ?? 0);
  check('a version is a new draft', r.status === 303 && made > open && r.loc.includes('n=version_made'), `${r.status} ${r.loc}`);
  const copy = made ? draft(made) : {};
  check('...in that language, linked, with the text and section', copy.language === 'es' && !!copy.translation_set && copy.translation_set === draft(open).translation_set && copy.body === BODY && copy.section === 'news' && ['new', 'in_review'].includes(copy.status) && !copy.slug && !copy.published_at);
  const photos = made ? q('SELECT url, alt, caption FROM draft_photos WHERE draft_id = ?', made) : [];
  check('...and the photos with their words', photos.length === 1 && photos[0].alt === 'A made-up blanket' && photos[0].caption === 'Made-up caption', JSON.stringify(photos));
  check('...audited with ids only', !!q("SELECT 1 FROM audit_log WHERE action = 'draft.create' AND target = ?", `draft:${made}`).length);
  r = await op('admin', open, 'make', { new_language: 'es' });
  check('a second one in that language is refused', r.loc.includes('e=translation_exists'), r.loc);
  r = await op('admin', open, 'make', { new_language: 'de' });
  check('a language not offered is refused', r.loc.includes('e=bad_language'), r.loc);
  r = await get(`/admin/drafts/${open}`, 'admin');
  check('each version is shown with its state', /data-version="draft"[\s\S]*?Español[\s\S]*?Draft/.test(r.text) && r.text.includes(`href="/admin/drafts/${made}"`));
  r = await op('writer', open, 'make', { new_language: 'fr' });
  check('someone who may not see the draft gets nothing', r.status === 404, `${r.status}`);
  const theirs = addDraft('Synthetic writer story', { by: 'writer', set: draft(open).translation_set, language: 'fr' });
  r = await get(`/admin/drafts/${theirs}`, 'writer');
  check('a version they may not see is not hinted at', r.status === 200 && !r.text.includes('Synthetic picnic plans'.concat('</a>')) && !r.text.includes(`/admin/drafts/${made}`) && !r.text.includes('data-version'));
  run('DELETE FROM drafts WHERE id = ?', theirs);
  r = await op('admin', made, 'unlink');
  check('unlink', r.loc.includes('n=translation_unlinked') && draft(made).translation_set !== draft(open).translation_set, `${r.loc}`);
  // Omission keeps: a save without the field leaves the language.
  await save('admin', made, {});
  check('a form without the field keeps the language', draft(made).language === 'es');
  r = await save2('admin', made, { language: 'de' });
  check('a choice not stored is said', r.status === 200 && r.data.language?.refused === true && draft(made).language === 'es', r.text.slice(0, 200));
}

async function publishing() {
  section('publishing versions');
  const set = 't:synthetic-harvest';
  const a = addDraft('Synthetic cosecha uno', { language: 'es', set: 's:4' });
  const harvestId = story('harvest').id;
  run('UPDATE drafts SET translation_set = ? WHERE id = ?', `s:${harvestId}`, a);
  let r = await publish('admin', a);
  esSlug = draft(a).slug;
  check('a version publishes as its own story', !!esSlug && story(esSlug).language === 'es' && story(esSlug).translation_set === `s:${harvestId}`, `${r.status} ${r.loc} ${esSlug}`);
  check('...writes nothing to the source story', story('harvest').translation_set === '' && story('harvest').language === '');
  const b = addDraft('Synthetic cosecha dos', { language: 'es', set: `s:${harvestId}` });
  r = await publish('admin', b);
  check('a second live version in that language is refused', !draft(b).slug && r.loc.includes('e=translation_live'), r.loc);
  run('DELETE FROM drafts WHERE id = ?', b);
  const [c, d] = [addDraft('Synthetic race one', { language: 'fr', set }), addDraft('Synthetic race two', { language: 'fr', set })];
  await Promise.all([publish('admin', c), publish('editor', d)]);
  check('two published at once: one is live', q("SELECT 1 FROM stories WHERE translation_set = ? AND language = 'fr' AND status = 'live'", set).length === 1, JSON.stringify([draft(c).slug, draft(d).slug]));
}

async function machine() {
  section('machine translations');
  const harvestSet = `s:${story('harvest').id}`;
  const id = addDraft('Synthetic récolte machine', { language: 'fr', set: harvestSet });
  let r = await save2('admin', id, { machinePresent: '1', machineTranslated: '1', language: 'fr' });
  check('a person marks it as machine translated', r.status === 200 && draft(id).machine_translated === 1, r.text.slice(0, 200));
  r = await get(`/admin/drafts/${id}`, 'admin');
  check('the editor lists the problem and offers the check', r.text.includes('The machine translation has not been checked') && r.text.includes('I have checked this translation'));
  r = await publish('admin', id);
  check('unchecked: single publish refused', !draft(id).slug && draft(id).status !== 'published', r.loc);
  r = await req('admin', 'POST', '/admin/bulk', [['action', 'publish'], ['step', 'run'], ['id', String(id)], [`v_${id}`, String(draft(id).updated_at)]]);
  check('unchecked: bulk publish refused', !draft(id).slug && r.status === 200 && r.text.includes('0 of 1'), `${r.status}`);
  run('UPDATE drafts SET publish_at = ?, publish_at_by = ? WHERE id = ?', Date.now() - 1000, PEOPLE.admin.id, id);
  await sleep(2500);
  check('unchecked: the schedule does not publish it', !draft(id).slug && draft(id).publish_error === 'translation_unchecked', `${draft(id).publish_error} ${draft(id).publish_fail_count}`);
  run('UPDATE drafts SET publish_at = NULL, publish_at_by = NULL, publish_error = NULL, publish_fail_count = 0 WHERE id = ?', id);
  r = await req('admin', 'POST', `/api/admin/drafts/${id}/schedule`, { version: String(draft(id).updated_at), date: '2031-01-01', time: '10:00', when: '2031-01-01T10:00' });
  check('unchecked: it cannot be scheduled', !draft(id).publish_at, `${r.status} ${r.loc}`);
  let refused = false;
  try { run("UPDATE drafts SET status = 'published' WHERE id = ?", id); } catch (e) { refused = /translation_unchecked/.test(e.message); }
  check('unchecked: the database itself refuses (an older release included)', refused);
  r = await op('writer', id, 'check');
  check('someone without the right cannot check it', !draft(id).translation_checked_version, `${r.status} ${r.loc}`);
  r = await req('editor', 'POST', `/api/admin/drafts/${id}/translation`, { op: 'check', version: String(draft(id).updated_at - 1), page_user: String(PEOPLE.editor.id) });
  check('the check is for the version on screen', !draft(id).translation_checked_version && r.loc.includes('e=conflict'), r.loc);
  r = await op('editor', id, 'check');
  check('an editor checks it', draft(id).translation_checked_version === draft(id).updated_at && draft(id).translation_checked_by === PEOPLE.editor.id, r.loc);
  await save('admin', id, { title: 'Synthetic récolte corrigée' });
  check('a person’s later save carries the check on', draft(id).translation_checked_version === draft(id).updated_at);
  run('UPDATE drafts SET updated_at = updated_at + 1 WHERE id = ?', id); // any other write
  r = await publish('admin', id);
  check('a write that does not carry it on ends it', !draft(id).slug, r.loc);
  await op('editor', id, 'check');
  r = await publish('admin', id);
  check('checked: it publishes', !!draft(id).slug && story(draft(id).slug).language === 'fr', `${r.loc}`);
  check('the check is audited', !!q("SELECT 1 FROM audit_log WHERE action = 'draft.translation_check' AND target = ?", `draft:${id}`).length);
}

async function agentApi() {
  section('the AI agent');
  const info = await agent('/api/agent/sections');
  check('the languages are listed', info.text.includes('translationOf') && info.text.includes('"es"') && info.text.includes('"fr"'), info.text.slice(0, 100));
  const base = { title: 'Synthetic agent translation', dek: 'Made up.', body: BODY, section: 'news', area: 'churches', author: 'Synthetic Author', sourceUrl: 'https://example.invalid/agent-1' };
  for (const [name, over, code] of [['an unknown language', { language: 'xx' }, 'bad_language'], ['not offered', { language: 'de' }, 'bad_language'], ['no language', { translationOf: 'plain-1' }, 'language_required'],
    ['an unknown story', { language: 'es', translationOf: 'nope' }, 'bad_translation_of'], ['the same language', { language: 'en', translationOf: 'plain-1' }, 'translation_same_language'], ['already there', { language: 'es', translationOf: 'harvest' }, 'translation_exists']]) {
    const r = await agent('/api/agent/stories', { ...base, ...over });
    check(`${name}: 400 ${code}`, r.status === 400 && r.text.includes(code), `${r.status} ${r.text.slice(0, 150)}`);
  }
  check('...and nothing is written', !q('SELECT 1 FROM drafts WHERE source_url = ?', base.sourceUrl).length);
  let r = await agent('/api/agent/stories', { ...base, language: 'es', translationOf: 'plain-1' });
  const id = Number(r.data.id ?? r.data.draftId ?? one('SELECT id FROM drafts WHERE source_url = ?', base.sourceUrl)?.id);
  check('a translation is a machine draft', r.status < 300 && draft(id).machine_translated === 1 && draft(id).language === 'es', `${r.status} ${r.text.slice(0, 200)}`);
  r = await agent(`/api/agent/stories/${id}`);
  check('read-back', r.text.includes('"language"') && r.text.includes('"machineTranslated":true') && r.text.includes('"translationChecked":false') && r.text.includes('plain-1'), r.text.slice(0, 300));
  r = await agent('/api/agent/stories', { ...base, machineTranslated: false, translationChecked: true });
  check('the agent cannot clear or set the check', draft(id).machine_translated === 1 && !draft(id).translation_checked_version, `${r.status}`);
  r = await agent('/api/agent/stories', { ...base, title: 'Synthetic agent translation two' });
  check('omitted keeps', draft(id).language === 'es' && !!draft(id).translation_set && draft(id).machine_translated === 1, `${r.status}`);
  // Checked, then changed by the agent (it is still new and untouched by anyone's edit).
  run('UPDATE drafts SET translation_checked_version = updated_at, translation_checked_by = ? WHERE id = ?', PEOPLE.editor.id, id);
  await agent('/api/agent/stories', { ...base, title: 'Synthetic agent translation three' });
  check('a write by the agent ends the check', draft(id).translation_checked_version !== draft(id).updated_at);
  r = await publish('admin', id);
  check('...so it cannot be published', !draft(id).slug, r.loc);
  // A check and the agent's write, then publish with the version that was checked.
  await op('editor', id, 'check');
  const checked = String(draft(id).updated_at);
  await agent('/api/agent/stories', { ...base, title: 'Synthetic agent translation four' });
  await req('admin', 'POST', `/api/admin/drafts/${id}/publish`, { version: checked, page_user: String(PEOPLE.admin.id) });
  check('an agent write between check and publish stops it', !draft(id).slug);
  r = await agent('/api/agent/stories', { ...base, language: null, translationOf: null });
  check('null clears', !draft(id).language && !draft(id).translation_set, `${r.status} ${JSON.stringify([draft(id).language, draft(id).translation_set])}`);
  r = await agent('/api/agent/stories/reopen', { slug: 'plain-2', requestId: 'synthetic-lang-001', changes: { language: 'fr' } });
  check('reopen takes a language', r.status < 300 && q("SELECT 1 FROM drafts WHERE slug = 'plain-2' AND language = 'fr'").length === 1 && story('plain-2').language === '', `${r.status} ${r.text.slice(0, 200)}`);
  r = await agent('/api/agent/stories/batch', { requestId: 'synthetic-lang-batch', stories: [{ ...base, sourceUrl: 'https://example.invalid/agent-batch', language: 'fr', translationOf: 'plain-3' }] });
  check('batch takes them too', q("SELECT 1 FROM drafts WHERE source_url = 'https://example.invalid/agent-batch' AND language = 'fr' AND machine_translated = 1").length === 1, `${r.status} ${r.text.slice(0, 200)}`);
}

const cardsOf = (html) => [...html.split('<main')[1].split('</main>')[0].matchAll(/href="\/stories\/([^"/]+)\/"/g)].map((m) => m[1]);
async function readers() {
  section('readers');
  let r = await get(`/stories/harvest/`);
  const en = r.text;
  check('a story with versions offers them by their own names', en.includes('Read this in:') && new RegExp(`<a href="/stories/${esSlug}/" lang="es" hreflang="es">Español</a>`).test(en) && en.includes('lang="fr" hreflang="fr">Français</a>'));
  check('...hreflang between them, x-default the main one, canonical itself', new RegExp(`rel="alternate" hreflang="es" href="[^"]*/stories/${esSlug}/"`).test(en) && /hreflang="en" href="[^"]*\/stories\/harvest\/"/.test(en) && /hreflang="x-default" href="[^"]*\/stories\/harvest\/"/.test(en) && /rel="canonical" href="[^"]*\/stories\/harvest\/"/.test(en));
  check('...the page says its language', en.includes('<html lang="en"') && /<body>/.test(en) && en.includes('"inLanguage":"en"') && en.includes('og:locale'));
  const es = (await get(`/stories/${esSlug}/`)).text;
  check('a story in another language: html says it, body the main one', es.includes('<html lang="es"') && /<body lang="en"/.test(es) && es.includes('"inLanguage":"es"'));
  check('...its own words carry it', /<h1[^>]*lang="es"/.test(es) && /class="dek" lang="es"/.test(es) && /id="article-body"[^>]*lang="es"/.test(es));
  check('...and it links back', es.includes('lang="en" hreflang="en">English</a>') && /hreflang="x-default" href="[^"]*\/stories\/harvest\/"/.test(es));
  check('a story with no version has no switch', !(await get('/stories/plain-1/')).text.includes('Read this in'));
  for (const u of ['/', '/news/', '/news/churches/', '/rss.xml']) {
    const x = (await get(u)).text;
    const listed = u === '/rss.xml' ? x.includes(`/stories/${esSlug}/`) : cardsOf(x).includes(esSlug);
    check(`${u}: a set appears once, in the main language`, x.includes('/stories/harvest/') && !listed);
  }
  const only = addDraft('Synthetic solo en español', { language: 'es' });
  await publish('admin', only);
  const soloSlug = draft(only).slug;
  r = await get('/news/');
  const card = r.text.match(new RegExp(`<a class="card [^>]*href="/stories/${soloSlug}/"[\\s\\S]*?</a>`))?.[0] ?? '';
  check('one only in another language shows, labelled', /lang="es">Synthetic solo/.test(card) && card.includes('lang="es">Español</span>'), card.slice(0, 300));
  r = await get('/language/es/');
  check('the language page lists everything in it', r.status === 200 && cardsOf(r.text).includes(esSlug) && cardsOf(r.text).includes(soloSlug) && !cardsOf(r.text).includes('harvest') && r.text.includes('<html lang="es"'), `${r.status} ${cardsOf(r.text)}`);
  check('...kept by its canonical address', (await get('/language/es')).headers.get('x-page-cache') === 'hit');
  for (const u of ['/language/de/', '/language/ES/', '/language/xx/', '/language/', '/language/es/page/2/', '/language/es/page/0/', '/language/es/extra/']) {
    const x = await get(u);
    check(`${u} is 404, not kept`, x.status === 404 && !x.headers.get('x-page-cache') && !(x.headers.get('cache-control') ?? '').includes('max-age'), `${x.status}`);
  }
  check('page 1 lives at the plain address', (await get('/language/es/page/1/')).loc === '/language/es/');
  const feed = JSON.parse((await get('/stories.json')).text);
  const list = feed.stories ?? feed.items;
  const h = list.find((s) => s.id === 'harvest'), e = list.find((s) => s.id === esSlug), p = list.find((s) => s.id === 'plain-1');
  check('stories.json keeps every version, with language and translations', h?.language === 'en' && h.translations.some((t) => t.language === 'es' && t.url.endsWith(`/stories/${esSlug}/`)) && e?.language === 'es' && !('language' in p) && !('translations' in p), JSON.stringify({ h: h?.translations, p: p && Object.keys(p) }));
  const studio = await req(null, 'GET', '/api/stories?limit=50', undefined, { Authorization: `Bearer ${PUBLISH}` });
  check('GET /api/stories too', studio.status === 200 && JSON.parse(studio.text).stories.find((s) => s.id === esSlug)?.language === 'es', `${studio.status}`);
  check('rss says an item’s language', (await get('/rss.xml')).text.includes('<dc:language>es</dc:language>'));
  await get('/api/search?q=synthetic'); await sleep(400);
  const found = JSON.parse((await get('/api/search?q=cosecha')).text);
  check('search finds every version and says its language', found.results?.some((x) => x.slug === esSlug && x.language === 'es' && x.languageName === 'Español'), JSON.stringify(found).slice(0, 300));
  const xml = (await get('/sitemap.xml')).text;
  check('the sitemap: alternates and the language page', xml.includes('xmlns:xhtml') && new RegExp(`hreflang="es" href="[^"]*/stories/${esSlug}/"`).test(xml) && xml.includes('/language/es/') && !xml.includes('/language/de/'));
  // A dead menu link to a language is not shown.
  const nav = { version: String(one('SELECT version v FROM site_navigation')?.v ?? 0), action: 'save' };
  [['Español', '/language/es/'], ['Deutsch', '/language/de/'], ['News', '/news/']].forEach(([label, href], i) => Object.assign(nav, { [`id.${i}`]: `l${i}`, [`order.${i}`]: String(i + 1), [`label.${i}`]: label, [`href.${i}`]: href, [`visible.${i}`]: 'on' }));
  r = await req('admin', 'POST', '/admin/navigation', nav);
  const items = JSON.parse((await get('/api/navigation')).text).items.map((i) => i.label);
  check('menu links to a language with no story are left out', items.join() === 'Español,News' && r.text.includes('A language’s page is there once'), items.join());
  const made = await req('admin', 'POST', '/admin/sections/new', { version: '0', page_user: String(PEOPLE.admin.id), label: 'Language', short: 'Language', blurb: 'x', key: 'language', action: 'review' });
  check('a new section cannot take the address', /is already used by the site/.test(made.text), `${made.status}`);

  const HOSTILE = '<script>alert(1)</script> "&\'';
  const bad = addDraft(HOSTILE, { language: 'es', set: `s:${story('plain-3').id}` });
  run('UPDATE drafts SET key_points = ? WHERE id = ?', JSON.stringify(['<img src=x onerror=alert(2)>']), bad);
  await publish('admin', bad);
  const badSlug = draft(bad).slug;
  for (const u of [`/stories/${badSlug}/`, '/language/es/', '/news/', '/stories/plain-3/', '/sitemap.xml', '/rss.xml']) {
    const x = await get(u);
    const outside = x.text.replace(/="[^"]*"/g, '');
    check(`${u}: a hostile title is escaped`, x.status === 200 && !outside.includes('<script>alert') && !outside.includes('<img src=x'), u);
  }
  run("UPDATE stories SET status = 'unpublished', rev = rev + 1 WHERE slug = ?", badSlug);

  // A main-language version that goes away: the oldest live one stands for the set.
  run("UPDATE stories SET status = 'unpublished', rev = rev + 1 WHERE slug = 'harvest'");
  await restart();
  const news = cardsOf((await get('/news/')).text);
  check('without the main one, the oldest live version is listed, once', news.filter((s) => s === esSlug).length === 1 && !news.includes('harvest') && news.filter((s) => s.startsWith('synthetic-recolte')).length === 0, news.join());
  run("UPDATE stories SET status = 'live', rev = rev + 1 WHERE slug = 'harvest'");

  feature();
  await sleep(1300);
  const off = (await get(`/stories/${esSlug}/`)).text;
  check('turned off: no switch, no language, the values kept', !off.includes('Read this in') && off.includes('<html lang="en"') && !off.includes('lang="es"') && story(esSlug).language === 'es' && (await get('/language/es/')).status === 404 && !(await get('/stories.json')).text.includes('"translations"') && !(await get('/sitemap.xml')).text.includes('hreflang'));
  check('...and both versions are listed', cardsOf((await get('/news/')).text).includes(esSlug));
  feature('languages');
  await sleep(1300);
}

// ---- the rule and the lists from the ways round them that a review found ----
const day = (ago) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
const studio = async (over) => { const r = await req(null, 'POST', '/api/publish', JSON.stringify({ newsletter: { name: 'Synthetic', issueDate: '2026-12-26' }, stories: [{ ref: 'one', section: 'news', area: 'churches', author: 'Synthetic', body: BODY, photos: [], ...over }] }), { Authorization: `Bearer ${PUBLISH}`, 'Content-Type': 'application/json' }); return { ...r, data: JSON.parse(r.text || '{}') }; };
const checkedNow = (id) => draft(id).machine_translated === 1 && draft(id).translation_checked_version === draft(id).updated_at;
const waits = (id) => draft(id).machine_translated === 1 && !checkedNow(id);
const madeId = (r) => Number(r.loc.match(/drafts\/(\d+)/)?.[1] ?? 0);

async function exactVersion() {
  section('checked means this exact version');
  // A copy of unchecked words is unchecked, whatever its language is set to.
  const src = addDraft('Synthetic copia sin leer', { language: 'es', set: 't:fx-copy', machine: true, by: 'news' });
  const copy = madeId(await op('news', src, 'make', { new_language: 'fr' }));
  check('a copy of an unchecked machine draft waits too', copy > 0 && waits(copy), String(copy));
  await save('news', copy, { language: 'es' });
  await publish('news', copy);
  check('...so its language cannot be set back and published', !draft(copy).slug);
  await op('editor', src, 'check');
  run('DELETE FROM drafts WHERE id = ?', copy);
  const second = madeId(await op('news', src, 'make', { new_language: 'fr' }));
  check('a copy of a checked one waits as well: the check was of the other draft', second > 0 && waits(second), String(second));
  await save('news', second, { language: 'es' });
  await publish('news', second);
  check('...so neither can that be published in the first language', !draft(second).slug);
  run('DELETE FROM drafts WHERE id = ?', second);
  // Steps that change no words carry the check; words by someone who may not check end it.
  const planned = await req('news', 'POST', `/api/admin/drafts/${src}/schedule`, { version: String(draft(src).updated_at), publish_at: `${day(-20)}T10:00` });
  check('scheduling keeps the check', !!draft(src).publish_at && checkedNow(src), planned.loc);
  await req('news', 'POST', `/api/admin/drafts/${src}/unschedule`, { version: String(draft(src).updated_at) });
  check('...and so does taking the schedule off', !draft(src).publish_at && checkedNow(src));
  await save('editor', src, { title: 'Synthetic copia leida' });
  check('a save by someone who may check keeps it', checkedNow(src));
  await save('news', src, { body: BODY + ' Rewritten by someone who may not check.' });
  check('a save by someone who may not check ends it', waits(src));
  await publish('news', src);
  check('...and it cannot be published', !draft(src).slug);
  // Restoring an earlier version.
  await op('editor', src, 'check');
  const rev = one('SELECT id FROM draft_revisions WHERE draft_id = ? ORDER BY id DESC', src).id;
  const back = await req('news', 'POST', `/api/admin/drafts/${src}/revisions`, { version: String(draft(src).updated_at), revisionId: String(rev) });
  check('an earlier version is restored', back.status === 200, back.text.slice(0, 150));
  check('restoring an earlier version ends it for them', waits(src));
  // Reopening the live story.
  await op('editor', src, 'check');
  await publish('editor', src);
  const live = draft(src).slug;
  check('checked, it publishes', !!live);
  await req('news', 'POST', '/api/admin/stories/edit', { slug: live });
  check('a live one opened again by someone who may not check waits', draft(src).status === 'in_review' && waits(src), draft(src).status);
  await op('editor', src, 'check');
  await publish('editor', src);
  await req('editor', 'POST', '/api/admin/stories/edit', { slug: live });
  check('...and by someone who may, it does not', draft(src).status === 'in_review' && checkedNow(src), draft(src).status);
  // With the feature off a waiting draft can still be checked and published.
  const off = addDraft('Synthetic espera apagada', { language: 'es', machine: true });
  const plain = addDraft('Synthetic nothing to check');
  feature(); await sleep(1300);
  let r = await get(`/admin/drafts/${off}`, 'editor');
  check('off: a waiting draft offers its check', r.text.includes('value="check"') && !r.text.includes('name="language"') && !r.text.includes('value="make"'));
  check('off: other steps and other drafts have none', (await op('editor', off, 'make', { new_language: 'fr' })).status === 404 && (await op('editor', plain, 'check')).status === 404);
  await op('news', off, 'check');
  check('off: still only by someone who may', waits(off));
  await op('editor', off, 'check');
  check('off: it can be checked', checkedNow(off));
  await publish('editor', off);
  check('...and published', !!draft(off).slug);
  feature('languages'); await sleep(1300);
}

async function history() {
  section('earlier versions remember whose words they were');
  const revisions = (id) => q('SELECT id, payload FROM draft_revisions WHERE draft_id = ? ORDER BY id DESC', id).map((r) => ({ id: r.id, ...JSON.parse(r.payload) }));
  const restore = (who, id, revision) => req(who, 'POST', `/api/admin/drafts/${id}/revisions`, { version: String(draft(id).updated_at), revisionId: String(revision) });
  const MACHINE = 'Texto sintetico de una maquina que nadie ha leido todavia, lo bastante largo para publicarse en esta prueba.';
  const send = (n, over) => agent('/api/agent/stories', { title: `Synthetic history ${n}`, body: MACHINE, section: 'news', area: 'churches', author: 'Synthetic', sourceUrl: `https://example.invalid/hist-${n}`, language: 'es', ...over });
  // The box is unticked with a rewrite, then the machine's words come back.
  let id = (await send('one')).data.id;
  await save('editor', id, { machinePresent: '1', body: BODY });
  check('an editor rewrites it and unticks the box', draft(id).machine_translated === 0 && draft(id).body === BODY);
  let old = revisions(id).find((r) => r.fields.body === MACHINE);
  check('the earlier version says it was a machine’s, beside the fields an older release reads', old?.machine === 'unchecked' && !('machine' in old.fields), JSON.stringify(old?.machine));
  await restore('news', id, old.id);
  check('restoring it brings the mark back', draft(id).body === MACHINE && waits(id));
  await publish('news', id);
  check('...so it cannot be published', !draft(id).slug);
  await save('editor', id, { machinePresent: '1', body: BODY });
  await restore('editor', id, revisions(id).find((r) => r.fields.body === MACHINE).id);
  check('unchecked words come back unchecked for anyone', draft(id).body === MACHINE && waits(id));
  // Words that had been checked.
  await op('editor', id, 'check');
  await save('news', id, { body: BODY + ' Changed.' });
  old = revisions(id)[0];
  check('a checked version is kept as checked, also when the change ended the check', old.machine === 'checked' && old.fields.body === MACHINE, String(old.machine));
  await restore('news', id, old.id);
  check('restored by someone who may not check, it waits', draft(id).body === MACHINE && waits(id));
  await restore('editor', id, old.id);
  check('...by someone who may, it is checked', draft(id).body === MACHINE && checkedNow(id));
  // A revision from before languages keeps the draft's mark.
  run("UPDATE draft_revisions SET payload = json_remove(payload, '$.machine') WHERE id = ?", old.id);
  await restore('news', id, old.id);
  check('a version that does not say keeps the mark', waits(id));
  await op('editor', id, 'check');
  await save('editor', id, { machinePresent: '1', title: 'Synthetic history one, by hand' });
  await restore('news', id, old.id);
  check('...and counts as unchecked once someone has said it was a machine’s and taken the mark off', draft(id).body === MACHINE && waits(id));
  // The words were saved before anyone ticked the box, several times.
  id = addDraft('Synthetic history late', { language: 'es', by: 'writer' });
  const BY_HAND = BODY + ' Written before any of it.';
  await save('writer', id, { body: BY_HAND });
  await save('writer', id, { body: MACHINE });
  await save('writer', id, { title: 'Synthetic history late, autosaved' });
  await save('writer', id, { machinePresent: '1', machineTranslated: '1' });
  await save('editor', id, { machinePresent: '1', body: BODY + ' Rewritten by hand.' });
  check('a mark taken off by an editor', draft(id).machine_translated === 0);
  const late = revisions(id).filter((x) => x.fields.body === MACHINE);
  check('every version of the words saved before the tick says a machine wrote them', late.length >= 2 && late.every((x) => x.machine === 'unchecked'), JSON.stringify(revisions(id).map((x) => x.machine)));
  for (const x of late) {
    await restore('news', id, x.id);
    await publish('news', id);
    check('...restored, it waits and is not published', draft(id).body === MACHINE && waits(id) && !draft(id).slug);
  }
  // Looking at a machine's version does not turn a person's own version into one.
  await restore('editor', id, revisions(id).find((x) => x.fields.body.includes('Rewritten')).id);
  await save('editor', id, { machinePresent: '1', title: 'Synthetic history late, by hand' });
  check('a version written by hand after that is still a person’s', revisions(id).filter((x) => x.fields.body.includes('Rewritten')).some((x) => x.machine === false), JSON.stringify(revisions(id).map((x) => [x.machine, x.fields.body.slice(-20)])));
  // Studio publishes over a rejected one: what it replaces stays a machine's in the history.
  id = (await send('two', { title: 'Synthetic history studio' })).data.id;
  await op('editor', id, 'check');
  await publish('editor', id);
  const slug = draft(id).slug, title = slug.slice(11).replaceAll('-', ' ');
  await agent('/api/agent/stories/reopen', { slug, requestId: 'synthetic-history-1', changes: { body: MACHINE + ' Otra vez.' } });
  await save('news', id, { title: 'Synthetic history studio x' });
  // Built from modules too, so that Studio's plain text is what takes them away.
  run('UPDATE drafts SET story_blocks = ? WHERE id = ?', JSON.stringify([{ id: 'p1', type: 'text', text: MACHINE + ' En partes.' }]), id);
  await req('news', 'POST', `/api/admin/drafts/${id}/reject`, { version: String(draft(id).updated_at), page_user: String(PEOPLE.news.id) });
  const r = await req(null, 'POST', '/api/publish', JSON.stringify({ newsletter: { name: 'Synthetic', issueDate: slug.slice(0, 10) }, stories: [{ ref: 'one', title, section: 'news', area: 'churches', author: 'Synthetic', body: BODY, photos: [] }] }), { Authorization: `Bearer ${PUBLISH}`, 'Content-Type': 'application/json' });
  check('Studio publishes over it', r.status === 200 && draft(id).status === 'published' && draft(id).machine_translated === 0, `${r.status} ${draft(id).status} ${slug} ${r.text.slice(0, 200)}`);
  check('...the history says what it took away', revisions(id)[0].machine === 'unchecked' && revisions(id)[0].fields.storyBlocks.length === 1, String(revisions(id)[0].machine));
  await req('news', 'POST', '/api/admin/stories/edit', { slug });
  await restore('news', id, revisions(id).find((x) => x.fields.body.includes('Otra vez')).id);
  check('opened again and restored, the agent’s words wait', draft(id).body.includes('En partes') && waits(id));
  await publish('news', id);
  check('...and are not published', !!story(slug) && !story(slug).body.includes('En partes'));
  // Without JavaScript the review buttons post the whole form.
  id = (await send('three', { language: 'fr' })).data.id;
  run('INSERT INTO draft_photos (draft_id, url, alt, caption, position, created_at) VALUES (?, ?, ?, ?, 0, 1)', id, 'https://example.invalid/three.jpg', 'A made-up stall', 'A made-up caption');
  const photo = one('SELECT id FROM draft_photos WHERE draft_id = ?', id).id;
  const approve = (caption, alt = 'A made-up stall') => req('news', 'POST', `/api/admin/drafts/${id}/approve`, { ...fields(id), language: 'fr', machinePresent: '1', page_user: String(PEOPLE.news.id), [`photo_${photo}_caption`]: caption, [`photo_${photo}_alt`]: alt });
  await op('editor', id, 'check');
  let a = await approve('A made-up caption');
  check('approving with nothing changed keeps the check', draft(id).review_state === 'approved' && checkedNow(id), a.loc);
  a = await approve('Another caption');
  check('...with a changed caption it ends', one('SELECT caption FROM draft_photos WHERE id = ?', photo).caption === 'Another caption' && waits(id), a.loc);
  await op('editor', id, 'check');
  a = await approve('Another caption', 'Another description');
  check('...and with a changed description', one('SELECT alt FROM draft_photos WHERE id = ?', photo).alt === 'Another description' && waits(id), a.loc);
}

async function agentMarks() {
  section('what the agent sends is marked by what it does');
  const send = (n, over) => agent('/api/agent/stories', { title: `Synthetic agent ${n}`, body: BODY, section: 'news', area: 'churches', author: 'Synthetic', sourceUrl: `https://example.invalid/fx-${n}`, ...over });
  const reopen = async (slug, changes) => { const r = await agent('/api/agent/stories/reopen', { slug, requestId: `synthetic-fx-${slug}-1`, changes }); return { ...r, row: one('SELECT * FROM drafts WHERE slug = ?', slug) }; };
  seedStories([['fx-a', {}], ['fx-b', {}], ['fx-c', {}], ['fx-d', {}], ['fx-orig', { language: 'es' }], ['fx-main', { set: 'fx-orig' }], ['fx-orig2', { language: 'es' }], ['fx-main2', { set: 'fx-orig2' }], ['fx-orig3', { language: 'es' }], ['fx-main3', { set: 'fx-orig3' }]]);
  let r = await reopen('fx-a', { language: 'es' });
  check('changing a live story’s language', r.row?.machine_translated === 1, r.text.slice(0, 150));
  r = await reopen('fx-main', { body: BODY + ' Rewritten.' });
  check('words for the main-language version of a story written in another', r.row?.machine_translated === 1, r.text.slice(0, 150));
  r = await reopen('fx-main2', { translationOf: null, title: 'Synthetic unlinked and rewritten' });
  check('...also when the same request takes it out of its set', r.row?.machine_translated === 1, r.text.slice(0, 150));
  r = await reopen('fx-main3', { featured: true });
  check('no words, no mark', r.row?.machine_translated === 0, r.text.slice(0, 150));
  r = await reopen('fx-b', { title: 'Synthetic ordinary change' });
  check('an ordinary story in the main language is not marked', r.row?.machine_translated === 0, r.text.slice(0, 150));
  r = await send('alone', { language: 'es' });
  check('a new draft in another language, linked to nothing', draft(r.data.id)?.machine_translated === 1, r.text.slice(0, 150));
  r = await send('main', {});
  check('a new draft in the main language is not marked', draft(r.data.id)?.machine_translated === 0, r.text.slice(0, 150));
  // Studio is not offered words nobody has checked.
  const list = async () => JSON.parse((await req(null, 'GET', '/api/stories?status=all&limit=100', undefined, { Authorization: `Bearer ${PUBLISH}` })).text).drafts?.map((d) => d.title) ?? [];
  const before = await list();
  check('GET /api/stories leaves an unchecked machine draft out', before.includes('Synthetic agent main') && !before.includes('Synthetic agent alone'), before.join());
  await op('editor', one("SELECT id FROM drafts WHERE title = 'Synthetic agent alone'").id, 'check');
  check('...and lists it once it is checked', (await list()).includes('Synthetic agent alone'));
}

async function studioOver() {
  section('IMConnected Studio over a machine draft');
  seedStories([['fx-s', {}], ['2026-12-26-synthetic-otra-vez', { language: 'es', set: 'fx-s', offline: true }], ['fx-s-es2', { language: 'es', set: 'fx-s' }], ['2026-12-26-synthetic-from-studio', { offline: true }]]);
  const rejected = addDraft('Synthetic rejected machine draft', { machine: true });
  run("UPDATE drafts SET status = 'rejected', rejected_at = 1, slug = '2026-12-26-synthetic-from-studio' WHERE id = ?", rejected);
  let r = await studio({ title: 'Synthetic from Studio' });
  check('a rejected machine draft does not stop a Studio publish', r.status === 200 && story('2026-12-26-synthetic-from-studio').status === 'live' && draft(rejected).status === 'published' && draft(rejected).machine_translated === 0, `${r.status} ${r.text.slice(0, 200)}`);
  r = await studio({ title: 'Synthetic otra vez' });
  check('a second live version in a language is a 400 that names the story', r.status === 400 && r.data.ref === 'one' && r.data.error.includes('Synthetic otra vez') && /same language/.test(r.data.error) && story('2026-12-26-synthetic-otra-vez').status !== 'live', `${r.status} ${r.text.slice(0, 200)}`);
}

async function notTold() {
  section('what an open draft says is not public');
  seedStories([['fx-p', {}], ['fx-p-es', { language: 'es', set: 'fx-p', title: 'Synthetic titulo publico' }]]);
  await req('editor', 'POST', '/api/admin/stories/edit', { slug: 'fx-p-es' });
  const hidden = one("SELECT id FROM drafts WHERE slug = 'fx-p-es'").id;
  await save('editor', hidden, { title: 'Synthetic EMBARGOED title', language: 'fr' });
  const theirs = addDraft('Synthetic by a writer', { by: 'writer', set: `s:${story('fx-p').id}`, language: 'fr' });
  let html = (await get(`/admin/drafts/${theirs}`, 'writer')).text.match(/<ul class="tr-versions"[\s\S]*?<\/ul>/)?.[0] ?? '';
  check('someone who can’t open it sees the live title, language and page', html.includes('Synthetic titulo publico') && !html.includes('EMBARGOED') && html.includes('Español') && html.includes('href="/stories/fx-p-es/"') && !html.includes(`/admin/drafts/${hidden}`), html);
  html = (await get(`/admin/drafts/${theirs}`, 'editor')).text.match(/<ul class="tr-versions"[\s\S]*?<\/ul>/)?.[0] ?? '';
  check('someone who can sees the draft', html.includes('EMBARGOED') && html.includes(`/admin/drafts/${hidden}`), html);
  const r = await agent('/api/agent/stories', { title: 'Synthetic agent guess', body: BODY, section: 'news', area: 'churches', author: 'Synthetic', sourceUrl: 'https://example.invalid/fx-guess', language: 'fr', translationOf: 'fx-p' });
  check('the agent is not told of a language that is not live', r.status < 300, `${r.status} ${r.text.slice(0, 200)}`);
  const e = await agent('/api/agent/stories', { title: 'Synthetic agent guess two', body: BODY, section: 'news', area: 'churches', author: 'Synthetic', sourceUrl: 'https://example.invalid/fx-guess2', language: 'es', translationOf: 'fx-p' });
  check('...and is told of the one that is', e.status === 400 && e.text.includes('translation_exists'), `${e.status} ${e.text.slice(0, 200)}`);
}

/** Live synthetic stories: [slug, { language, set: the slug whose set it joins, date, title, section, area, offline, ...columns }]. */
function seedStories(list) {
  withDb((d) => {
    for (const [slug, { language = '', set, date = day(5), title = `Synthetic ${slug}`, section: where = 'news', area = where === 'news' ? 'churches' : '', offline = false, ...rest }] of list) {
      d.prepare(INSERT).run(slug, title, date, now + tick, now + tick++);
      const more = { language, section: where, area, ...(set ? { translation_set: `s:${d.prepare('SELECT id FROM stories WHERE slug = ?').get(set).id}` } : {}), ...(offline ? { status: 'unpublished' } : {}), ...rest };
      d.prepare(`UPDATE stories SET ${Object.keys(more).map((k) => `${k} = ?`).join(', ')}, rev = rev + 1 WHERE slug = ?`).run(...Object.values(more), slug);
    }
  });
}

async function lists() {
  section('lists filter first, then show each story once');
  const event = JSON.stringify({ kind: 'event', eventDate: '2031-04-02', location: 'Hall', links: [] });
  run("INSERT INTO newsletter_issues (number, date, title, created_at, updated_at) VALUES (5, '2026-09-20', 'Synthetic five', 1, 1)");
  run("INSERT INTO topics (id, slug, name, name_key, created_at, updated_at) VALUES (1, 'fx-topic', 'Synthetic topic', 'synthetic topic', 1, 1)");
  run("INSERT INTO series (id, slug, name, name_key, created_at, updated_at) VALUES (1, 'fx-series', 'Synthetic series', 'synthetic series', 1, 1)");
  run("INSERT INTO site_groups (key, name, short_name, position) VALUES ('north', 'Synthetic North', '', 1)");
  run('UPDATE newsletter_issues SET cover_story = ? WHERE number = 5', 'fx-i-es');
  seedStories([
    ['fx-i', { date: day(400) }], ['fx-i-es', { language: 'es', set: 'fx-i', newsletter_issue: 5, date: day(400) }],
    ['fx-j', { date: day(401), newsletter_issue: 5 }], ['fx-j-es', { language: 'es', set: 'fx-j', newsletter_issue: 5, date: day(401) }],
    ['fx-e', { date: day(400) }], ['fx-e-es', { language: 'es', set: 'fx-e', announcement: event, date: day(400) }],
    ['fx-f', { date: day(0) }], ['fx-f-es', { language: 'es', set: 'fx-f', featured: 1, date: day(0) }],
    ['fx-o', { date: day(400), section: 'youth' }], ['fx-o-es', { language: 'es', set: 'fx-o', date: day(1), section: 'features' }],
    ['fx-t', { date: day(300), topics: '[1]', section: 'kids' }], ['fx-u', { date: day(300) }], ['fx-u-es', { language: 'es', set: 'fx-u', topics: '[1]', date: day(300) }],
    ['fx-g', { date: day(300), group_key: '' }], ['fx-g-es', { language: 'es', set: 'fx-g', group_key: 'north', date: day(300) }],
    ['fx-1', { series_id: 1, series_part: 1, date: day(303) }], ['fx-1-es', { language: 'es', set: 'fx-1', series_id: 1, series_part: 1, date: day(303) }],
    ['fx-2', { series_id: 1, series_part: 2, date: day(302) }], ['fx-2-es', { language: 'es', set: 'fx-2', series_id: 1, series_part: 9, date: day(302) }],
    ['fx-3', { series_id: 1, series_part: 3, date: day(301) }],
  ]);
  feature('languages', 'groups');
  run('INSERT INTO group_settings (id, version, word, plural, updated_at, section_filter) VALUES (1, 1, ?, ?, 1, 1) ON CONFLICT (id) DO UPDATE SET section_filter = 1', 'Conference', 'Conferences');
  await restart();
  let r = await get('/issues/5/');
  let cards = cardsOf(r.text);
  check('an issue keeps a story that is in it in one language only', r.status === 200 && cards.includes('fx-i-es') && !cards.includes('fx-i'), `${r.status} ${cards}`);
  check('...and shows one in it twice once', cards.includes('fx-j') && !cards.includes('fx-j-es'), cards.join());
  check('...the list of issues too', cardsOf((await get('/issues/')).text).includes('fx-i-es'));
  run('UPDATE newsletter_issues SET cover_story = ? WHERE number = 5', 'fx-j-es');
  const home = (await get('/')).text;
  const panel = home.match(/<section class="featured-panel"[\s\S]*?<\/section>/)?.[0] ?? '';
  check('the board keeps an event that is one in one language only', (await get('/announcements/')).text.includes('href="/stories/fx-e-es/"'));
  check('...and so does the home page', home.match(/fx-e-es/) !== null);
  check('featured in one language, the story is', panel.includes('/stories/fx-f/') || panel.includes('/stories/fx-f-es/'), panel.slice(0, 200));
  check('...as the version lists show', panel.includes('/stories/fx-f/'));
  check('a story new in one language only is on the home page', cardsOf(home).includes('fx-o-es'), cardsOf(home).join());
  check('the latest issue on the home page counts each story once', />Sent[\s\S]{0,120}· 2 stories</.test(home), home.match(/>Sent[\s\S]{0,140}/)?.[0]);
  const related = (await get('/stories/fx-t/')).text.split('id="article-body"')[1] ?? '';
  check('related: a topic shared by one version', related.includes('/stories/fx-u-es/'));
  cards = cardsOf((await get('/news/?group=north')).text);
  check('a section narrowed to a group keeps a version that is in it', cards.includes('fx-g-es') && !cards.includes('fx-g'), cards.join());
  check('...and the group’s page', cardsOf((await get('/groups/north/')).text).includes('fx-g-es'));
  // Series.
  const place = async (slug) => (await get(`/stories/${slug}/`)).text.match(/article-series">([^<]*)/)?.[1].trim();
  const two = (await get('/stories/fx-2-es/')).text;
  check('a series counts a story once', await place('fx-1') === 'Part 1 of 3 in' && await place('fx-3') === 'Part 3 of 3 in', `${await place('fx-1')} ${await place('fx-3')}`);
  check('...a version takes its story’s place', await place('fx-2-es') === 'Part 2 of 3 in' && await place('fx-1-es') === 'Part 1 of 3 in', await place('fx-2-es'));
  const steps = [...(two.match(/<nav class="series-nav"[\s\S]*?<\/nav>/)?.[0] ?? '').matchAll(/<a[^>]*href="\/stories\/(fx-[123][^"/]*)\/"/g)].map((m) => m[1]);
  check('...and the parts before and after are other stories', steps.includes('fx-1') && steps.includes('fx-3') && !steps.includes('fx-2'), steps.join());
  const typed = (await get('/admin/topics/series/1', 'admin')).text + (await get('/admin/topics?series=1', 'admin')).text;
  if (typed.includes('Shown as part')) check('the dashboard says the same', typed.includes('of 3 ·') && !typed.includes('of 5 ·'));
  // One block of the home page, several areas or sections: never two versions of a story.
  seedStories([...[1, 2, 3, 4].map((i) => [`fx-top${i}`, { date: day(1) }]), ['fx-w', { area: 'schools', date: day(0) }], ['fx-w-es', { language: 'es', set: 'fx-w', area: 'camp', date: day(0) }],
    ['fx-v', { section: 'features', date: day(4) }], ['fx-v-es', { language: 'es', set: 'fx-v', section: 'youth', area: 'pathfinders', date: day(4) }],
    ['fx-x', { section: 'features', additional_sections: '["youth"]', date: day(4) }]]);
  await restart();
  const blocks = (await get('/')).text.split(/<section /);
  const areas = blocks.filter((b) => b.includes('area-col')).join('');
  check('the areas of a section show a story in one language', areas.includes('/stories/fx-w/') !== areas.includes('/stories/fx-w-es/'), [...new Set(areas.match(/stories\/[\w-]+/g))].join(' '));
  const all = blocks.join('');
  check('...and so do two section rails', all.includes('/stories/fx-v/') && !all.includes('/stories/fx-v-es/'));
  check('...the same story may still be in both', (all.match(/href="\/stories\/fx-x\/"/g) ?? []).length >= 2, String((all.match(/href="\/stories\/fx-x\/"/g) ?? []).length));
  // Sitemaps.
  const xml = (await get('/sitemap.xml')).text, entry = xml.match(/<url><loc>[^<]*\/stories\/fx-f-es\/<\/loc>.*?<\/url>/)?.[0] ?? '';
  check('the sitemap names the version for everyone else', /hreflang="x-default" href="[^"]*\/stories\/fx-f\/"/.test(entry), entry);
  check('...one place for each language', (entry.match(/hreflang=/g) ?? []).length === 3, entry);
  run("UPDATE stories SET language = 'zh-Hant', first_live_at = ?, rev = rev + 1 WHERE slug = 'fx-f-es'", Date.now() - 1000);
  seedStories([['fx-zh', { language: 'zh-Hans', date: day(0), first_live_at: Date.now() - 1000 }]]);
  await restart();
  const news = (await get('/news-sitemap.xml')).text;
  check('the news sitemap says Chinese by place', news.includes('<news:language>zh-cn<') && news.includes('<news:language>zh-tw<') && !/zh-han/i.test(news), news.slice(0, 400));
  check('...the ordinary one by script', (await get('/sitemap.xml')).text.includes('hreflang="zh-Hant"'));
  // The site check: 11 stories in two languages fill one page, not two.
  const many = [];
  for (let i = 0; i < 11; i++) many.push([`fx-k${i}`, { section: 'kids', date: day(200) }], [`fx-k${i}-es`, { section: 'kids', language: 'es', set: `fx-k${i}`, date: day(200) }]);
  seedStories(many);
  run("UPDATE stories SET body = body || ' [older](/kids/page/2/)', rev = rev + 1 WHERE slug = 'fx-3'");
  await restart();
  check('a second page the section does not have', (await get('/kids/page/2/')).status === 404);
  check('...is a dead link in the site check', (await get('/admin/site-check', 'admin')).text.includes('/kids/page/2'));
  feature('languages');
  run("DELETE FROM stories WHERE slug LIKE 'fx-%' OR slug LIKE '2026-12-26-synthetic-%'");
  await restart();
}

async function linkSteps() {
  section('making and undoing links');
  // A version made while its source is being published: the publish has read the draft, but not written yet.
  const src = addDraft('Synthetic published while copied', { by: 'admin' });
  fs.writeFileSync(HOLD, '1');
  const going = publish('admin', src);
  await sleep(700);
  const id = madeId(await op('editor', src, 'make', { new_language: 'es' }));
  fs.rmSync(HOLD);
  await going;
  const slug = draft(src).slug;
  check('a version made during a publish stays linked', !!slug && id > 0 && !!story(slug).translation_set && story(slug).translation_set === draft(id).translation_set, JSON.stringify([slug, id, slug && story(slug).translation_set, id && draft(id).translation_set]));
  // Unlinking moves a story's rev; an Undo of "link existing stories" must still work afterwards.
  await publish('admin', id);
  await req('admin', 'POST', '/api/admin/stories/edit', { slug });
  const batch = Number(run("INSERT INTO profile_link_batches (kind, profile_id, created_at) VALUES ('author', 1, 1)").lastInsertRowid);
  run('INSERT INTO profile_link_items (batch_id, slug, rev) VALUES (?, ?, ?)', batch, slug, story(slug).rev);
  const r = await op('admin', src, 'unlink');
  check('unlinking keeps an earlier step undoable', r.loc.includes('n=translation_unlinked') && one('SELECT rev FROM profile_link_items WHERE batch_id = ?', batch).rev === story(slug).rev, r.loc);
  run('DELETE FROM profile_link_batches WHERE id = ?', batch);
}

async function rollback() {
  if (!OLD_ROOT) { console.log('SKIP  the release before on the upgraded database (set OLD_ROOT)'); return; }
  section('rolled back to the release before');
  const id = addDraft('Synthetic unchecked before rollback', { language: 'es', machine: true });
  await stop();
  await start(OLD_ROOT);
  const home = await get('/'), one_ = await get(`/stories/${esSlug}/`), feed = await get('/stories.json');
  check('it runs: home, a version and the feed', home.status === 200 && one_.status === 200 && feed.status === 200 && !feed.text.includes('"translations"'), `${home.status} ${one_.status} ${feed.status}`);
  await publish('admin', id);
  check('it cannot publish an unchecked machine draft', !draft(id).slug && draft(id).status !== 'published' && !q("SELECT 1 FROM stories WHERE title = 'Synthetic unchecked before rollback'").length);
  const before = story(esSlug);
  await req('admin', 'POST', `/api/admin/drafts/${addDraft('Synthetic written by the old release')}/publish`, { version: String(one("SELECT updated_at u FROM drafts ORDER BY id DESC").u), page_user: String(PEOPLE.admin.id) });
  check('its writes leave languages alone', story(esSlug).language === before.language && story(esSlug).translation_set === before.translation_set);
  await stop();
  await start();
  check('updated again: back', (await get(`/stories/harvest/`)).text.includes('Read this in') && (await get('/language/es/')).status === 200);
}

async function big() {
  if (process.env.SKIP_BIG) { console.log('SKIP  20,000 stories (SKIP_BIG)'); return; }
  section('20,000 stories');
  await stop();
  withDb((d) => {
    d.exec('BEGIN');
    const link = d.prepare("UPDATE stories SET language = ?, translation_set = ?, rev = rev + 1 WHERE id = ?");
    for (let i = 0; i < 20000; i++) {
      const r = d.prepare(INSERT).run(`big-${i}`, `Synthetic big ${i}`, '2026-03-01', now + i, now + i);
      // Every second one is a Spanish version of the one before it.
      if (i % 2) link.run('es', `s:${Number(r.lastInsertRowid) - 1}`, r.lastInsertRowid);
    }
    d.exec('COMMIT');
  });
  await start();
  const time = async (u) => { const t = Date.now(); const r = await get(u); return [r.status, Date.now() - t]; };
  for (const u of ['/', '/news/', '/news/page/300/', '/stories/big-3/', '/language/es/', '/language/es/page/400/', '/sitemap.xml', '/stories.json']) {
    const [status, ms] = await time(u);
    console.log(`      ${u}: ${ms} ms`);
    check(`${u} answers in good time`, status === 200 && ms < 8000, `${status} ${ms} ms`);
  }
  await stop();
  withDb((d) => d.exec("DELETE FROM stories WHERE slug LIKE 'big-%'"));
  await start();
}

async function screens() {
  if (!process.env.PLAYWRIGHT_ROOT) { console.log('SKIP  browser checks (set PLAYWRIGHT_ROOT)'); return; }
  if (!findPlaywright()) return;
  section('browser');
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'node_modules', 'x.js'));
  const { chromium } = await import(pathToFileURL(require.resolve('playwright')).href).then((m) => m.default ?? m);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const axe = process.env.AXE_JS ? fs.readFileSync(process.env.AXE_JS, 'utf8') : '';
  if (!axe) console.log('SKIP  axe (set AXE_JS)');
  const open = async (width, who, opts = {}) => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce', ...opts });
    await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
    if (who) { const [name, value] = PEOPLE[who].cookie.split('='); await context.addCookies([{ name, value, url: BASE.replace('http:', 'https:'), secure: true }].map((c) => ({ name: c.name, value: c.value, domain: 'localhost', path: '/', secure: true }))); }
    return { context, page: await context.newPage() };
  };
  const src = addDraft('Synthetic picnic in the park', { by: 'admin' });
  await op('admin', src, 'make', { new_language: 'es' });
  const version = one('SELECT id FROM drafts ORDER BY id DESC').id;
  await save('admin', version, { machinePresent: '1', machineTranslated: '1' });
  const pages = [['editor', `/admin/drafts/${version}`, '#translation-card'], ['settings', '/admin/languages', '.lang-form'], ['story', `/stories/${esSlug}/`, '.article-languages'], ['language', '/language/es/', '.sec-grid']];
  for (const width of [360, 390, 768, 1280]) {
    const { context, page } = await open(width, 'admin');
    for (const [name, url, main] of pages) {
      await page.goto(BASE + url, { waitUntil: 'load' });
      if (name === 'editor') {
        const tab = page.locator('[role="tab"]', { hasText: 'Settings' });
        if (await tab.count() && await tab.first().isVisible()) await tab.first().click();
        await page.locator('#translation-card').scrollIntoViewIfNeeded().catch(() => {});
      }
      check(`${name} at ${width}: it is there`, await page.locator(main).first().isVisible(), url);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      check(`${name} at ${width}: no sideways scroll`, over <= 0, `${over}px`);
      const small = await page.$$eval('.article-languages a, .lang-check, .lang-form button, #translation-card button, #translation-card select, #translation-card label.ed-check', (els) => els.filter((e) => e.getClientRects().length).map((e) => [e.textContent.trim().slice(0, 40), Math.round(e.getBoundingClientRect().width), e.getBoundingClientRect().height]).filter((r) => r[2] < 43.5 || r[1] < 43.5));
      check(`${name} at ${width}: targets are 44px`, !small.length, JSON.stringify(small));
      if (SHOTS && (width === 1280 || width === 390)) await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: name === 'story' || name === 'settings' });
      if (axe && (width === 390 || width === 1280)) {
        await page.addScriptTag({ content: axe });
        const scope = name === 'editor' ? '#translation-card' : 'main';
        const found = await page.evaluate(async (s) => (await window.axe.run(s, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`), scope);
        check(`${name} at ${width}: axe`, !found.length, found.join(' | '));
      }
    }
    await context.close();
  }
  const { context, page } = await open(390, 'admin', { javaScriptEnabled: false });
  await page.goto(BASE + `/stories/harvest/`);
  await page.focus(`.article-languages a[hreflang="es"]`);
  await page.keyboard.press('Enter');
  await page.waitForURL(`**/stories/${esSlug}/`);
  check('the switch works with the keyboard, without JavaScript', true);
  await page.goto(BASE + '/admin/languages');
  await page.check('input[name="offered"][value="de"]');
  await page.locator('.lang-form button').press('Enter');
  await page.waitForURL('**n=saved');
  check('settings save without JavaScript', JSON.parse(one('SELECT offered o FROM language_settings').o).includes('de'));
  await page.goto(BASE + `/admin/drafts/${version}`);
  await page.locator('#translation-card button[value="check"]').press('Enter');
  await page.waitForLoadState('load');
  check('the check works without JavaScript', draft(version).translation_checked_version === draft(version).updated_at, page.url());
  await context.close();
}

try {
  seed();
  await upgradeAndOff();
  await settings();
  await versions();
  await publishing();
  await machine();
  await agentApi();
  await readers();
  // TRY_ALL=1 goes on to the next part when one throws (to see what an older build does).
  if (process.env.TRY_ALL) for (const part of [exactVersion, history, agentMarks, studioOver, notTold, lists, linkSteps]) { try { await part(); } catch (e) { check(part.name, false, e.message); if (server.exitCode !== null) await start(); } }
  else { await exactVersion(); await history(); await agentMarks(); await studioOver(); await notTold(); await lists(); await linkSteps(); }
  await rollback();
  await screens();
  await big();
  check('the server logged no error', !/\[stories\]|TypeError|ReferenceError|SqliteError/.test(logs.join('')), logs.join('').match(/.*(\[stories\]|TypeError|ReferenceError|SqliteError).*/g)?.slice(0, 5).join('\n'));
} finally {
  await browser?.close();
  await stop();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
