// Issue #187: administrators edit section names, descriptions, order and categories. With nothing saved the site is the
// same as before; saved definitions show everywhere; keys never change; old clients and stories in a hidden category
// lose nothing; rolling back and forward keeps the data. Real servers on throwaway DATA_DIRs, synthetic data only.
// Run `npm run build` first.
//   BASE_REF   the commit before editable sections (default 825b4c7); BASE_ROOT an already built checkout of it. Without
//              either the identity and rollback checks SKIP with a line saying so.
//   PORT (default 6240; uses +1, +2, +3). Browser checks need PLAYWRIGHT_ROOT and CHROMIUM_PATH; AXE_JS; SHOTS=<dir>.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { DEFAULT_SECTIONS, SECTION_KEYS } from '../src/lib/site.ts';
import { RESERVED_AREA_KEYS, normalizeSections, readableSections, readSectionsForm, sectionInputs, sectionsJson, sectionChanges } from '../src/lib/section-settings.ts';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd(), PORT = Number(process.env.PORT || 6240);
const at = (n) => `http://localhost:${PORT + n}`;
const BASE = at(0), OLD = at(1), SECOND = at(2);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-sections-'));
const DATA = path.join(scratch, 'data'), OLD_DATA = path.join(scratch, 'old-data');
const AGENT = 'synthetic-agent-token-0123456789abcdef-sections', STUDIO = 'synthetic-studio-token-0123456789abcdef-sections';
let checks = 0, db; const servers = [], logs = [], notes = [], failed = [];
const check = (name, ok, info = '') => {
  if (ok) { checks++; console.log('PASS ' + name); return; }
  console.log(`FAIL ${name}${info ? `\n     ${String(info).slice(0, 900)}` : ''}`);
  if (process.env.KEEP_GOING) { failed.push(name); return; }
  assert.fail(name);
};
const skip = (why) => { console.log(`SKIPPED: ${why}`); notes.push(why); };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => createHash('sha256').update(s).digest('hex');
const DAY = 86400000, now = Date.now(), day = (n) => new Date(now - n * DAY).toISOString().slice(0, 10);

/* ===================== rules ===================== */
{
  const D = DEFAULT_SECTIONS, inputs = () => structuredClone(sectionInputs(D));
  const refuses = (change, words) => { const i = inputs(); change(i); try { normalizeSections(i, D); return false; } catch (e) { return words ? e.message.includes(words) : true; } };
  check('the defaults pass the strict rules unchanged', sectionsJson(normalizeSections(inputs(), D)) === sectionsJson(D) && sectionChanges(D, normalizeSections(inputs(), D)).length === 0);
  check('a label is one line of plain text within its limit', refuses((i) => { i[0].label = ''; }) && refuses((i) => { i[0].label = 'x'.repeat(41); }) && refuses((i) => { i[0].short = 'x'.repeat(21); }) && refuses((i) => { i[0].blurb = 'x'.repeat(201); }) && refuses((i) => { i[0].label = 'Ne\u202ews'; }) && refuses((i) => { i[0].areas[0].label = 'a\u0000b'; }));
  check('labels are unique ignoring case and spacing', refuses((i) => { i[1].label = ' n E w S '; }, 'used twice') && refuses((i) => { i[1].short = 'NEWS'; }, 'used twice') && refuses((i) => { i[0].areas[1].label = 'conference'; }, 'used twice'));
  check('a saved category cannot be left out, renamed by key or invented', refuses((i) => { i[0].areas.pop(); }, 'hidden, never removed') && refuses((i) => { i[0].areas[0].key = 'renamed'; }) && refuses((i) => { i[1].areas.push({ key: 'forged', label: 'Forged', hidden: false }); }));
  check('every section must be there, at least one open to the public and one category showing where one is required', refuses((i) => { i.pop(); }) && refuses((i) => { i.forEach((s) => { s.submittable = false; }); }, 'at least one section') && refuses((i) => { i[0].areas.forEach((a) => { a.hidden = true; }); }, 'not hidden'));
  const i = inputs();
  i[1].areas.push({ key: '', label: 'Page', hidden: false }, { key: '', label: 'News', hidden: false }, { key: '', label: 'Camp', hidden: false }, { key: '', label: 'Sample Story', hidden: false }, { key: '', label: '健康', hidden: false }, { key: '', label: 'Health & Wéllness', hidden: false });
  const made = normalizeSections(i, D, (k) => k === 'sample-story')[1].areas.map((a) => a.key);
  check('a new key comes from the name and never takes a route word, a section key, another category or a story address', JSON.stringify(made) === JSON.stringify(['page-2', 'news-2', 'camp-2', 'sample-story-2', 'category', 'health-wellness']), JSON.stringify(made));
  check('"page" and "columns" are reserved', RESERVED_AREA_KEYS.includes('page') && RESERVED_AREA_KEYS.includes('columns'));
  for (const raw of ['', 'nonsense', '{}', '{"sections":5}']) check(`an unreadable stored value ${JSON.stringify(raw)} means the defaults`, sectionsJson(readableSections(raw)) === sectionsJson(D));
  const bad = readableSections(JSON.stringify({ sections: [{ key: 'kids', label: 'Children', blurb: 7, areas: [{ key: 'page', label: 'x' }, { key: 'crafts', label: '' }] }, { key: 'bogus' }, { key: 'news', label: '', areas: [] }] }));
  check('bad parts fall back one by one; a category with a usable key is kept', bad[0].label === 'Children' && bad[0].blurb === D[3].blurb && JSON.stringify(bad[0].areas) === JSON.stringify([{ key: 'crafts', label: 'Crafts' }]) && bad[1].label === 'News' && bad[1].areas.length === 4 && bad.length === 4, JSON.stringify(bad.slice(0, 2)));
  const form = new FormData();
  form.append('section', 'news'); form.append('section', 'news'); form.append('section', 'bogus');
  form.set('areaLabel.news.0', 'Camp'); form.set('areaKey.news.0', 'camp'); form.set('new.news', '  Music  ');
  const read = readSectionsForm(form);
  check('the form reader takes each section once and adds a typed category', read.length === 1 && read[0].areas.length === 2 && read[0].areas[1].label === 'Music' && read[0].areas[1].key === '');
}

/* ===================== a failed first read ===================== */
{
  const dir = path.join(scratch, 'unreadable'); fs.mkdirSync(dir);
  const was = process.env.DATA_DIR; process.env.DATA_DIR = dir;
  const { sections, onSectionsChanged } = await import('../src/lib/sections.ts');
  let told = 0; onSectionsChanged(() => { told++; });
  const file = path.join(dir, 'imconnected.db');
  fs.writeFileSync(file, 'this is not a database, and is long enough to be read as a broken one '.repeat(20));
  const first = sections();
  fs.renameSync(file, `${file}.broken`);
  const made = openDatabase(dir); runMigrations(made, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  made.prepare('INSERT INTO section_settings(id,version,data,updated_at) VALUES(1,1,?,?)').run(sectionsJson(DEFAULT_SECTIONS.map((s) => (s.key === 'news' ? { ...s, label: 'Recovered News' } : s))), now);
  made.close();
  await delay(1100);
  const after = sections();
  check('after a failed first read, the first good one gives the saved names and counts as a change (the page cache is cleared)', sectionsJson(first) === sectionsJson(DEFAULT_SECTIONS) && after.find((s) => s.key === 'news').label === 'Recovered News' && told === 1, `${after[0].label} ${told}`);
  if (was === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = was;
}

/* ===================== only sections.ts gives out the definitions ===================== */
{
  const ALLOWED = ['src/lib/site.ts', 'src/lib/sections.ts', 'src/lib/section-settings.ts'];
  const files = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }).map(String).filter((f) => /\.(astro|ts|mjs|js)$/.test(f)).map((f) => `src/${f}`);
  const readers = files.filter((f) => !ALLOWED.includes(f) && /\bDEFAULT_SECTIONS\b|\bdefaultSection\b/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  check('no file in src reads the default definitions except sections.ts and the rules beside it', files.length > 100 && !readers.length, readers.join(', '));
}

/* ===================== servers ===================== */
function start(root, n, dataDir, label, extra = {}) {
  const server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: root, env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT + n), DATA_DIR: dataDir, SITE_URL: at(n), AUTH_SECRET: 'synthetic-sections-auth-' + 's'.repeat(40), AGENT_API_TOKEN: AGENT, PUBLISH_TOKEN: STUDIO, SUBMIT_RATE_LIMIT: '1000', TRUST_PROXY: 'true', NODE_OPTIONS: `--require ${path.join(ROOT, 'scripts/test-dns-preload.cjs')}`, TURNSTILE_SECRET_KEY: '', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(`[${label}] ${d}`)); server.stderr.on('data', (d) => logs.push(`[${label}] ${d}`));
  servers.push(server);
  server.ready = (async () => {
    for (let i = 0; i < 100; i++) {
      try { await fetch(`${at(n)}/admin/login`); } catch { await delay(100); continue; }
      for (let j = 0; j < 100; j++) { if ((await (await fetch(`${at(n)}/api/search?q=sample`)).json().catch(() => ({}))).ok) break; await delay(100); }
      return true;
    }
    return false;
  })();
  return server;
}
const stop = async (s) => { if (s.exitCode !== null) return; const gone = new Promise((r) => s.once('exit', r)); s.kill(); await gone; };

/** A build of the site from before this change (BASE_ROOT, or BASE_REF exported and built), or why there is none. */
function baseBuild() {
  const has = (dir) => fs.existsSync(path.join(dir, 'src/lib/sections.ts'));
  if (process.env.BASE_ROOT) return has(process.env.BASE_ROOT) ? { why: 'BASE_ROOT already has editable sections' } : { root: process.env.BASE_ROOT };
  const ref = process.env.BASE_REF || '825b4c7';
  const dir = path.join(scratch, 'base'); fs.mkdirSync(dir);
  try { execFileSync('sh', ['-c', 'git archive "$1" -o "$2/base.tar" && tar -x -f "$2/base.tar" -C "$2"', 'sh', ref, dir], { cwd: ROOT, stdio: 'ignore' }); } catch { return { why: `${ref} is not in this checkout` }; }
  if (has(dir)) return { why: `${ref} already has editable sections` };
  execFileSync(process.execPath, [path.join(astro(), 'astro/bin/astro.mjs'), 'build'], { cwd: (fs.symlinkSync(astro(), path.join(dir, 'node_modules')), dir), stdio: 'ignore' });
  return { root: dir };
}
const astro = () => { let m = ROOT; while (!fs.existsSync(path.join(m, 'node_modules/astro')) && path.dirname(m) !== m) m = path.dirname(m); return path.join(m, 'node_modules'); };

/* ===================== synthetic site ===================== */
const sessions = {};
function seed() {
  db = openDatabase(DATA); runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  const run = (sql, ...v) => db.prepare(sql).run(...v);
  run('INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?)', 'git_adopted_at', String(now), now);
  for (const [key, role, access] of [['admin', 'admin', 'full'], ['editor', 'editor', 'full'], ['section', 'editor', 'section'], ['contributor', 'editor', 'contributor']]) {
    const id = Number(run("INSERT INTO users(email,name,role,access,status,created_at,updated_at) VALUES(?,?,?,?,'active',?,?)", `${key}@synthetic.invalid`, `Synthetic ${key}`, role, access, now, now).lastInsertRowid);
    if (access === 'section') { run('INSERT INTO user_sections(user_id,section) VALUES(?,?)', id, 'news'); run('INSERT INTO user_sections(user_id,section) VALUES(?,?)', id, 'youth'); }
    const token = randomBytes(32).toString('base64url');
    run('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)', sha(token), id, now, now, now + 3 * 3600000);
    sessions[key] = { id, token };
  }
  run("INSERT INTO newsletter_issues(number,date,title,created_at,updated_at) VALUES(1,?,'A sample issue',?,?)", day(10), now, now);
  let n = 0;
  const story = (slug, title, section, area, extra = [], more = {}) => run(`INSERT INTO stories(slug,title,dek,section,area,author,church,date,body,featured,draft,status,source,published_at,updated_at,announcement,additional_sections,newsletter_issue)
    VALUES(?,?,?,?,?,'Synthetic Author','Synthetic Church',?,?,?,0,'live','editor',?,?,?,?,?)`, slug, title, 'A made-up summary.', section, area, day(++n), 'A made-up paragraph of this sample story.', more.featured ?? 0, now - n * DAY, now, more.announcement ? JSON.stringify(more.announcement) : null, JSON.stringify(extra), more.issue ?? null);
  story('sample-panel', 'Sample featured story', 'features', '', [], { featured: 1, issue: 1 });
  story('sample-camp', 'Sample camp week', 'news', 'camp', ['youth', 'kids'], { issue: 1 });
  story('sample-school', 'Sample school day', 'news', 'schools', [], { issue: 1 });
  story('sample-church', 'Sample church supper', 'news', 'churches');
  story('sample-conference', 'Sample conference meeting', 'news', 'conference');
  story('sample-youth', 'Sample youth breakfast', 'youth', 'youth');
  story('sample-path', 'Sample pathfinder hike', 'youth', 'pathfinders', ['news']);
  story('sample-kids', 'Sample children plant bulbs', 'kids', '');
  story('sample-feature', 'Sample long feature', 'features', '');
  story('sample-event', 'Sample community supper', 'youth', 'adventurers', [], { announcement: { kind: 'event', eventDate: day(-9), location: 'Sample Hall', links: [] } });
}

const get = async (url, role, base = BASE, headers = {}) => { const res = await fetch(base + url, { redirect: 'manual', headers: { ...(role ? { Cookie: `__Host-imc_session=${sessions[role].token}`, Origin: base } : {}), ...headers } }); return { status: res.status, text: await res.text(), headers: res.headers }; };
const post = async (url, fields, role = 'admin', extra = {}, base = BASE) => { const res = await fetch(base + url, { method: 'POST', redirect: 'manual', headers: { ...(role ? { Cookie: `__Host-imc_session=${sessions[role].token}` } : {}), Origin: base, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', ...extra }, body: new URLSearchParams(fields) }); return { status: res.status, text: await res.text(), headers: res.headers }; };
const json = async (url, options = {}, base = BASE) => { const res = await fetch(base + url, options); return { status: res.status, data: await res.json().catch(() => ({})) }; };
const agent = (url, body) => json(url, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${AGENT}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
const studio = (url, body, base = BASE) => json(url, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${STUDIO}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }, base);
const submit = async (fields) => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ name: 'Riley Sample', church: 'Example Hills Church', email: 'riley.sample@e2e-mail.com', title: `Sample submission ${randomBytes(4).toString('hex')}`, body: 'A made-up sentence for the form. '.repeat(9), consent: 'yes', ...fields })) form.set(k, v);
  const res = await fetch(`${BASE}/api/submit`, { method: 'POST', headers: { Accept: 'application/json', Origin: BASE }, body: form });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
};
const row = (slug) => db.prepare('SELECT section,area,additional_sections FROM stories WHERE slug=?').get(slug);
const stored = () => db.prepare('SELECT version,data FROM section_settings WHERE id=1').get();
const audits = () => db.prepare("SELECT detail FROM audit_log WHERE action='sections.update' ORDER BY id").all().map((r) => JSON.parse(r.detail));
const contentDump = () => sha(JSON.stringify(['stories', 'drafts', 'site_navigation', 'homepage_layout'].map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all())));

/** The form fields /admin/sections posts for a list of section inputs. */
function sectionFields(list, version, action, extra = {}) {
  const f = [['version', String(version)], ['page_user', String(sessions.admin.id)], ['action', action]];
  for (const s of list) {
    f.push(['section', s.key], [`label.${s.key}`, s.label], [`short.${s.key}`, s.short], [`blurb.${s.key}`, s.blurb]);
    if (s.submittable) f.push([`submittable.${s.key}`, '1']);
    s.areas.forEach((a, i) => { f.push([`areaKey.${s.key}.${i}`, a.key], [`areaLabel.${s.key}.${i}`, a.label]); if (a.hidden) f.push([`areaHidden.${s.key}.${i}`, '1']); });
  }
  return [...f, ...Object.entries(extra)];
}
const current = () => structuredClone(sectionInputs(readableSections(stored()?.data ?? '')));
const saveWith = async (change) => { const list = current(); const next = change(list) ?? list; const r = await post('/admin/sections', sectionFields(next, stored()?.version ?? 0, 'confirm')); assert.equal(r.status, 200, `save: ${r.status} ${/admin-error[^>]*>([^<]+)/.exec(r.text)?.[1]}`); return r; };

// What may differ from before without anyone seeing it: script bodies and built file names, and the one new sidebar link.
/** The new editor (issues #221, #223) is later than the older build: leave out its own markup, and nothing else, before comparing. */
/** Issue #223 tied these fields, which the new editor moves out of the form, to it by name. Others that have the attribute keep it. */
const tied = (s) => s.replace(/<input\b[^>]*>/g, (tag) => (/ name="(title|dek|keyPointsPresent|keyPoint[0-2]|photo_\d+_(alt|caption|fit|fitFill|focalX|focalY|zoom)|photoLayout)"/.test(tag) ? tag.replace(' form="draft-form"', '') : tag))
  .replace(/ data-problem-kind(="[^"]*")?/g, '').replace(/ data-review-back(="[^"]*")?/g, '').replace(/ id="raw-html-warning"/g, '');
const withoutCanvas = (s) => tied(s).replace(/<div class="cv-page" data-canvas-readonly=[^>]*><\/div>/g, '').replace(/<div class="cv-switch"[^>]*><button[^>]*>Try the new editor<\/button>\s*<\/div>/g, '')
  .replace(/<div class="cv" id="canvas-editor"[\s\S]*?<div class="cv-menu"[^>]*><\/div>\s*<\/div>/g, '').replace(/ data-classic-words(="[^"]*")?/g, '');
// Issue #250 added one form to the dashboard's menu, "Try the new dashboard"; only exactly that may differ.
const normalize = (s) => withoutCanvas(s).replace(/<form method="post" action="\/api\/admin\/dashboard"><input type="hidden" name="page_user" value="\d+"><input type="hidden" name="to" value="new"><button type="submit" title="Try the new dashboard"><span class="adm-label">Try the new dashboard<\/span><\/button><\/form>/g, '').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '<script></script>').replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '').replace(/<link rel="stylesheet"[^>]*>/g, '')
  .replace(/<a\b[^>]*href="\/admin\/sections"[^>]*>[\s\S]*?<\/a>/g, '').replace(/\/_astro\/[^"'?]+?\.css/g, '/_astro/style.css').replace(/\/_astro\/([^"'?]+?)\.[\w-]{8}\.js/g, '/_astro/$1.js')
  // Issue #262 added one menu link, Search.
  .replace(/<li><a href="\/admin\/search" title="Reader search"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '')
  // Issue #296 added one menu link, Features.
  .replace(/<li><a href="\/admin\/features" title="Features"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '')
  // Issue #247 added one menu link, Connections; nothing else may differ.
  .replace(/<li><a href="\/admin\/services" title="Connections"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '')
  // Issue #249 added one more, Email notices.
  .replace(/<li><a href="\/admin\/notices" title="Email notices"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '')
  .replace(/<li><a href="\/admin\/security" title="Sign-in and security"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '')
  // Issue #245 renamed the Editors link to People and added Roles.
  .replace(/<li><a href="\/admin\/(editors|roles)" title="[^"]*"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/g, '')
  .replace(/data-astro-cid-\w+(="true")?/g, '').replace(/custom-[0-9a-f-]{36}/g, 'custom-id').replaceAll(OLD, BASE).replaceAll(`localhost:${PORT + 1}`, `localhost:${PORT}`).replace(/"generated": ?"[^"]+"/, '"generated":""').replace(/<li>\s*<\/li>/g, '').replace(/\s+/g, ' ');

const PUBLIC = ['/', '/news/', '/news/camp/', '/features/', '/youth/', '/youth/pathfinders/', '/kids/', '/stories/sample-camp/', '/stories/sample-event/', '/announcements/', '/issues/', '/issues/1/', '/churches/', '/submit/', '/search/', '/confirm/', '/not-a-page/'];
const FEEDS = ['/rss.xml', '/stories.json', '/api/navigation', '/api/search?q=sample', '/api/search?q=sample&section=news'];
const ADMIN = ['/admin', '/admin/announcements', '/admin/events', '/admin/published', '/admin/published?section=news', '/admin/calendar', '/admin/my-work', '/admin/homepage', '/admin/navigation', '/admin/appearance', '/admin/header-footer', '/admin/issues', '/admin/media'];

let browser;
try {
  seed();
  /* drafts made through the agent, so both builds hold the same rows */
  let server = start(ROOT, 0, DATA, 'new'); check('this build starts', await server.ready);
  const made = await agent('/api/agent/stories', { title: 'Sample agent draft', body: 'A made-up body that is long enough to be accepted by the agent interface, twice over.', section: 'news', area: 'schools', author: 'Synthetic Author', church: 'Synthetic Church', sourceUrl: 'https://example.org/sample-source' });
  check('nothing saved: the agent creates a draft as before', made.status === 201, JSON.stringify(made));
  const draftId = made.data.id;
  await stop(server); db.close(); fs.cpSync(DATA, OLD_DATA, { recursive: true }); db = openDatabase(DATA);
  const base = baseBuild(), oldRoot = base.root;
  if (!oldRoot) skip(`the identity and rollback checks, because ${base.why}`);
  server = start(ROOT, 0, DATA, 'new'); check('this build starts again', await server.ready);
  check('the migration adds an empty settings table', !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='section_settings'").get() && !stored());

  /* ===================== nothing saved: the same as before ===================== */
  if (oldRoot) {
    const old = start(oldRoot, 1, OLD_DATA, 'base'); check('the earlier build starts on the same data', await old.ready);
    const differ = [];
    const same = (name, a, b) => { const x = normalize(a.text), y = normalize(b.text); if (a.status === b.status && x === y) return; let i = 0; while (i < x.length && x[i] === y[i]) i++; differ.push(`${name} (${a.status}/${b.status}) at ${i}: ${x.slice(i - 80, i + 80)} | ${y.slice(i - 80, i + 80)}`); };
    for (const url of [...PUBLIC, ...FEEDS]) same(url, await get(url, null, OLD), await get(url));
    for (const url of [...ADMIN, `/admin/drafts/${draftId}`, `/admin/drafts/${draftId}/publish`, `/admin/drafts/${draftId}/notes`]) same(url, await get(url, 'admin', OLD), await get(url, 'admin'));
    for (const url of ['/admin', '/admin/published']) same(`${url} (section editor)`, await get(url, 'section', OLD), await get(url, 'section'));
    for (const action of ['edit', 'editstory']) { const fields = action === 'edit' ? [['action', action], ['step', 'fields'], ['id', String(draftId)], [`v_${draftId}`, '1']] : [['action', action], ['step', 'fields'], ['slug', 'sample-camp']]; same(`bulk ${action}`, await post('/admin/bulk', fields, 'admin', {}, OLD), await post('/admin/bulk', fields)); }
    for (const [name, url, token] of [['agent sections', '/api/agent/sections', AGENT], ['studio sections', '/api/publish', STUDIO], ['studio stories', '/api/stories?limit=100', STUDIO], ['agent read', `/api/agent/stories/${draftId}`, AGENT]]) {
      const h = { Authorization: `Bearer ${token}` };
      same(name, await get(url, null, OLD, h), await get(url, null, BASE, h));
    }
    check(`nothing saved: ${PUBLIC.length + FEEDS.length} public pages and feeds, the dashboard pages and the APIs are the same as before`, !differ.length, differ.join('\n     '));
    // And they look the same: the built CSS can be ordered differently in <head> without the text above showing it.
    if (process.env.PLAYWRIGHT_ROOT && findPlaywright()) {
      const { chromium } = createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json'))('playwright');
      const look = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
      const pixels = [];
      const urls = ['/', '/news/', '/stories/sample-camp/', '/submit/', '/search/', '/admin/header-footer', '/admin/homepage', '/admin/appearance', '/admin/published', `/admin/drafts/${draftId}`, `/admin/drafts/${draftId}/publish`];
      for (const width of [390, 1280]) {
        const shots = [];
        for (const base of [OLD, BASE]) {
          const ctx = await look.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
          await ctx.route((url) => url.hostname !== 'localhost', (route) => route.abort());
          await ctx.setExtraHTTPHeaders({ Cookie: `__Host-imc_session=${sessions.admin.token}` });
          // The one new sidebar link is taken out of the page before it is laid out, and the later "Try the new editor" button hidden.
          // Links added or renamed since are taken out of both builds' menus.
          await ctx.route((url) => url.hostname === 'localhost' && url.pathname.startsWith('/admin'), async (route) => { const res = await route.fetch(); await route.fulfill({ response: res, body: (await res.text()).replace(/<li[^>]*>\s*<a\b[^>]*href="\/admin\/(search|sections|services|editors|roles|security)"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/g, '').replace('<div class="cv-switch"', '<div style="display:none" class="cv-switch"') }); });
          const p = await ctx.newPage(), all = [];
          for (const url of urls) {
            await p.goto(base + url, { waitUntil: 'networkidle' });
            await p.evaluate(() => { document.querySelectorAll('img[loading=lazy]').forEach((i) => { i.loading = 'eager'; }); });
            await p.waitForLoadState('networkidle');
            all.push(await p.screenshot({ fullPage: true, animations: 'disabled' }));
          }
          shots.push(all); await ctx.close();
          if (process.env.SHOTS && base === OLD) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); for (const [url, name] of [['/', 'home'], ['/news/', 'news'], ['/submit/', 'submit']]) fs.writeFileSync(path.join(process.env.SHOTS, `before-${name}-${width}.png`), all[urls.indexOf(url)]); }
        }
        urls.forEach((url, i) => { if (!shots[0][i].equals(shots[1][i])) { pixels.push(`${width} ${url}`); const dir = process.env.SHOTS || os.tmpdir(); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `diff-${width}-${i}-before.png`), shots[0][i]); fs.writeFileSync(path.join(dir, `diff-${width}-${i}-after.png`), shots[1][i]); } });
      }
      await look.close();
      check(`nothing saved: ${urls.length} pages are pixel for pixel the same at 390 and 1280px`, !pixels.length, pixels.join('; '));
    }
    await stop(old);
  }

  /* ===================== who may, and what is refused ===================== */
  let page = await get('/admin/sections', 'admin');
  check('the page lists the four sections with their fixed addresses', page.status === 200 && SECTION_KEYS.every((k) => page.text.includes(`Web address /${k}/ (fixed)`)) && page.headers.get('cache-control') === 'no-store');
  check('the sidebar links to it for administrators only', (await get('/admin', 'admin')).text.includes('href="/admin/sections"') && !(await get('/admin', 'editor')).text.includes('href="/admin/sections"'));
  for (const role of ['editor', 'section', 'contributor']) check(`${role}: the page and saving are refused`, (await get('/admin/sections', role)).status === 403 && (await post('/admin/sections', sectionFields(current(), 0, 'confirm'), role)).status === 403 && !stored());
  check('signed out, or from another site: refused', (await post('/admin/sections', sectionFields(current(), 0, 'confirm'), null)).status === 302 && (await post('/admin/sections', sectionFields(current(), 0, 'confirm'), 'admin', { Origin: 'https://evil.example' })).status === 403 && !stored());
  const renamed = () => { const l = current(); l[0].label = 'Conference News'; return l; };
  let r = await post('/admin/sections', sectionFields(renamed(), 0, 'review'));
  check('Review changes lists them and saves nothing', r.status === 200 && r.text.includes('“News” is renamed to “Conference News”') && r.text.includes('Save these changes') && !stored() && !audits().length);
  check('the review carries the version it was made from', /name="version" value="0"/.test(r.text));
  r = await post('/admin/sections', sectionFields(current(), 0, 'confirm'));
  check('confirming no change writes nothing', r.status === 200 && r.text.includes('Nothing was different') && !stored() && !audits().length);
  r = await post('/admin/sections', sectionFields(renamed(), 0, 'confirm').map(([k, v]) => [k, k === 'page_user' ? String(sessions.editor.id) : v]));
  check('a page opened by someone else on a shared computer saves nothing', r.status === 409 && !stored());
  r = await post('/admin/sections', sectionFields(renamed().map((s) => (s.key === 'news' ? { ...s, areas: s.areas.slice(1) } : s)), 0, 'confirm'));
  check('a form that leaves a category out is refused and says why', r.status === 400 && r.text.includes('hidden, never removed') && !stored());
  const dup = renamed(); dup[1].label = 'conference  news';
  r = await post('/admin/sections', sectionFields(dup, 0, 'confirm'));
  check('a refused save says why and keeps what was typed', r.status === 400 && r.text.includes('used twice') && r.text.includes('value="Conference News"') && !stored());
  r = await post('/admin/sections', sectionFields(current(), 0, 'up:kids'));
  check('Move up stages the order and saves nothing', r.status === 200 && r.text.indexOf('id="section-kids"') < r.text.indexOf('id="section-youth"') && r.text.includes('Unsaved changes') && !stored());
  r = await post('/admin/sections', sectionFields(current(), 0, 'add:kids', { 'new.kids': 'Crafts' }));
  check('Add category stages a row and saves nothing', r.status === 200 && /name="areaLabel\.kids\.0"[^>]*value="Crafts"|value="Crafts"[^>]*name="areaLabel\.kids\.0"/.test(r.text) && !stored());
  for (const url of ['/', '/news/', '/stories/sample-camp/']) await get(url);
  check('pages are cached before the save', (await get('/news/')).headers.get('x-page-cache') === 'hit');
  const second = start(ROOT, 2, DATA, 'second'); check('a second process starts on the same data', await second.ready);
  await get('/', null, SECOND); await get('/news/', null, SECOND);
  check('its pages are cached too', (await get('/news/', null, SECOND)).headers.get('x-page-cache') === 'hit');

  /* ===================== changed definitions ===================== */
  // A saved menu and a saved home page layout, made before the change.
  const navItems = [{ id: 'home', label: 'Latest', href: '/', visible: true }, { id: 'news', label: 'News', href: '/news/', visible: true }, { id: 'youth', label: 'Youth & Pathfinders', href: '/youth/', visible: true }];
  db.prepare('INSERT INTO site_navigation(id,version,items,newsletter_signup,updated_at) VALUES(1,1,?,\'\',?)').run(JSON.stringify(navItems), now);
  const before = contentDump();
  r = await post('/admin/sections', sectionFields(renamed(), 0, 'review'));
  check('the review says the saved menu keeps its wording', r.text.includes('still says “News”'));
  check('and that built-in wording becomes plain, with how many changes there are', r.text.includes('Built-in wording that names News, such as “All news”, becomes plain wording') && r.text.includes('1 change to check.'));
  const shortOnly = current(); shortOnly.find((s) => s.key === 'youth').short = 'Teens';
  check('a new short name says so too', (await post('/admin/sections', sectionFields(shortOnly, 0, 'review'))).text.includes('such as “More youth news”, becomes plain wording, such as “More Teens”'));
  const onlyAdded = current(); onlyAdded[0].areas.forEach((a) => { a.hidden = true; }); onlyAdded[0].areas.push({ key: '', label: 'Missions', hidden: false });
  check('the review warns when nobody could submit to News without JavaScript', (await post('/admin/sections', sectionFields(onlyAdded, 0, 'review'))).text.includes('People without JavaScript will not be able to submit to News'));
  check('and does not warn otherwise', !r.text.includes('without JavaScript will not'));
  const change = (list) => {
    const by = Object.fromEntries(list.map((s) => [s.key, s]));
    Object.assign(by.news, { label: 'Conference News', short: 'ConfNews', blurb: 'Made-up <b>news</b> & "notes".' });
    by.news.areas = by.news.areas.map((a) => (a.key === 'camp' ? { ...a, label: 'Camp Ground' } : a.key === 'schools' ? { ...a, hidden: true } : a));
    by.news.areas.push({ key: '', label: 'Health & Wellness', hidden: false });
    by.features.areas.push({ key: '', label: 'Testimonies', hidden: false });
    Object.assign(by.youth, { label: 'Young Adults', short: 'Adults' });
    by.features.submittable = false;
    return [by.kids, by.news, by.features, by.youth];
  };
  await saveWith(change);
  check('a save is version 1 and writes one audit entry with field names only', stored().version === 1 && audits().length === 1 && JSON.stringify(Object.keys(audits()[0])) === '["version","changed"]' && ['order', 'news.label', 'news.areas', 'features.submittable', 'features.areas', 'youth.label'].every((f) => audits()[0].changed.includes(f)) && !JSON.stringify(audits()[0]).includes('Young Adults'), JSON.stringify(audits()));
  check('no story, draft, menu or home page row changed', contentDump() === before);
  const saved = readableSections(stored().data);
  check('keys did not change; new categories got keys from their names', JSON.stringify(saved.map((s) => s.key)) === '["kids","news","features","youth"]' && JSON.stringify(saved[1].areas.map((a) => a.key)) === '["conference","churches","schools","camp","health-wellness"]' && saved[2].areas[0].key === 'testimonies');

  const home = await get('/');
  check('the very next request is rendered again, with the new names, order and description', home.headers.get('x-page-cache') === 'miss' && home.text.includes('Young Adults') && home.text.includes('ConfNews') && !home.text.includes('Youth &amp; Pathfinders</a></li>'));
  check('the home page heading that named News now names the section as it is', home.text.includes('All Conference News') && !home.text.includes('All news →') && !home.text.includes('All conference news'));
  const community = /<section class="block community-section"[\s\S]*?<\/section>/.exec(home.text)?.[0] ?? '';
  check('the home page shows the News categories but not the hidden one', community.includes('href="/news/camp/"') && community.includes('href="/news/health-wellness/"') && !community.includes('href="/news/schools/"'));
  const footer = /data-chrome="sections"[\s\S]*?<ul[^>]*>([\s\S]*?)<\/ul>/.exec(home.text)[1];
  check('the footer lists the sections in the new order', ['/kids/', '/news/', '/features/', '/youth/'].every((h, i, a) => i === 0 || footer.indexOf(a[i - 1]) < footer.indexOf(h)));
  check('the saved menu keeps its own wording', /data-navigation-items[^>]*>[\s\S]*?href="\/news\/"[^>]*>News<\/a>/.test(home.text));
  await delay(1200);
  check('the second process drops its cached pages and shows the change', (await get('/news/', null, SECOND)).text.includes('Conference News'));
  await stop(second);
  const news = await get('/news/');
  check('the section page has the new name, the description escaped, renamed and added chips and no hidden one', news.text.includes('<h1') && news.text.includes('Conference News') && news.text.includes('Made-up &lt;b&gt;news&lt;/b&gt;') && !/<main[\s\S]*<\/main>/.exec(news.text)[0].includes('<b>news</b>') && news.text.includes('href="/news/health-wellness/"') && news.text.includes('Camp Ground') && !news.text.includes('href="/news/schools/"'), JSON.stringify([news.status, news.text.includes('Conference News'), news.text.includes('Made-up &lt;b&gt;news&lt;/b&gt;'), news.text.includes('<b>news</b>'), news.text.includes('href="/news/health-wellness/"'), news.text.includes('Camp Ground'), news.text.includes('href="/news/schools/"'), /<header class="page-head">[\s\S]{0,600}/.exec(news.text)?.[0]]));
  const hidden = await get('/news/schools/');
  check('a hidden category keeps its page and its story', hidden.status === 200 && hidden.text.includes('Sample school day') && hidden.text.includes('href="/news/schools/"'));
  check('new categories have pages; an unknown one is 404', (await get('/news/health-wellness/')).status === 200 && (await get('/features/testimonies/')).status === 200 && (await get('/news/nothing/')).status === 404 && (await get('/news/page/')).status === 404);
  const rss = (await get('/rss.xml')).text;
  check('RSS names sections and categories as they are now', rss.includes('<category>Conference News / Camp Ground</category>') && rss.includes('<category>Young Adults</category>'));
  const camp = (await get('/stories/sample-camp/')).text;
  check('the story page lists its other sections in the new order', camp.indexOf('href="/kids/"') > 0 && camp.indexOf('>Kids</a>') < camp.indexOf('>Young Adults</a>'));
  const feed = JSON.parse((await get('/stories.json')).text), item = feed.stories.find((s) => s.url.includes('sample-camp'));
  const oldFeedShape = ['section', 'sectionLabel', 'area', 'areaLabel'].every((k) => k in item);
  check('/stories.json keeps keys, shape and version and carries the current labels', feed.version === 1 && oldFeedShape && item.section === 'news' && item.area === 'camp' && item.sectionLabel === 'Conference News' && item.areaLabel === 'Camp Ground' && JSON.stringify(item.additionalSections) === '["kids","youth"]', JSON.stringify(item));
  check('the stored order of extra sections was not rewritten', row('sample-camp').additional_sections === '["youth","kids"]');
  const nav = JSON.parse((await get('/api/navigation')).text);
  check('/api/navigation adds the current sections, visible categories only', nav.sections.map((s) => s.label).join() === 'Kids,Conference News,Features,Young Adults' && !JSON.stringify(nav.sections).includes('schools') && nav.sections[2].areaRequired === false && nav.sections[1].areaRequired === true && nav.items[1].label === 'News');
  db.prepare('DELETE FROM site_navigation').run();
  const follows = JSON.parse((await get('/api/navigation')).text);
  check('a menu never saved follows the names and the order', follows.items.map((i) => i.label).join() === 'Latest,Kids,Conference News,Features,Young Adults,Announcements,Issues', follows.items.map((i) => i.label).join());
  const agentList = (await agent('/api/agent/sections')).data;
  check('the agent list has current labels, unchanged keys, no hidden category, and marks optional ones', agentList.sections.map((s) => s.key).join() === 'kids,news,features,youth' && agentList.sections[1].label === 'Conference News' && !agentList.sections[1].areas.some((a) => a.key === 'schools') && agentList.sections[2].areaRequired === false && agentList.sections[0].areas === null && !('areaRequired' in agentList.sections[1]));
  const studioList = (await studio('/api/publish')).data.sections;
  check('the Studio list too', studioList.map((s) => s.label).join() === 'Kids,Conference News,Features,Young Adults');
  check('the Studio list leaves out the hidden category and marks where one is optional', !studioList[1].areas.some((a) => a.key === 'schools') && studioList[2].areaRequired === false && !('areaRequired' in studioList[1]) && !('areaRequired' in studioList[0]), JSON.stringify(studioList));
  check('search filters still take the keys', (await json('/api/search?q=sample&section=news')).data.ok === true && (await json('/api/search?q=sample&section=columns')).data.ok === true);
  for (const [url, role, words] of [['/admin/published', 'admin', ['Conference News (', 'Young Adults (']], [`/admin/drafts/${draftId}`, 'admin', ['>Conference News</option>', 'Schools (hidden from new stories)', 'Young Adults']], ['/admin/homepage', 'admin', ['Young Adults', 'The Conference News areas side by side.']], ['/admin/editors', 'admin', ['Sections: Conference News, Young Adults', 'Young Adults']], ['/admin', 'section', ['Conference News, Young Adults']], ['/admin/appearance', 'admin', ['Conference News']]]) {
    const text = (await get(url, role)).text;
    check(`${url} (${role}) uses the current names`, words.every((w) => text.includes(w)), words.filter((w) => !text.includes(w)).join(', '));
  }
  const bulk = (await post('/admin/bulk', [['action', 'editstory'], ['step', 'fields'], ['slug', 'sample-camp']])).text;
  check('bulk edit offers current names, no hidden category, and "no category" where it is optional', bulk.includes('>Conference News / Camp Ground</option>') && !bulk.includes('/ Schools</option>') && /value="features\|"[^>]*>Features</.test(bulk) && bulk.includes('>Features / Testimonies</option>') && !/value="news\|"/.test(bulk));

  /* ===================== the public form is checked against the current definitions ===================== */
  r = await submit({ section: 'news', area: 'camp' });
  check('a form loaded earlier still works where its choice still exists', r.status === 200 && r.ok, JSON.stringify(r));
  r = await submit({ section: 'news', area: 'schools' });
  check('a category hidden since is refused and said', r.status === 400 && r.error.includes('“Schools” is no longer offered') && r.error.includes('Camp Ground'), r.error);
  r = await submit({ section: 'features' });
  check('a section closed since is refused and said', r.status === 400 && r.error.includes('Features isn’t taking submissions'), r.error);
  r = await submit({ section: 'columns' });
  check('the retired Columns key follows Features, closed too', r.status === 400, r.error);
  r = await submit({ section: 'kids' });
  check('a section without categories needs none', r.status === 200, JSON.stringify(r));
  r = await submit({ section: 'kids', area: 'camp' });
  check('a category of another section is explained with current names', r.status === 400 && r.error === '“Camp Ground” is a category of Conference News, but you chose Kids, which has none. Choose Conference News as the section, or leave the category blank.', r.error);
  r = await submit({ section: 'news', area: 'health-wellness' });
  check('an added category is accepted', r.status === 200, JSON.stringify(r));

  /* ===================== old clients and stories in a hidden category ===================== */
  const draftRow = (id = draftId) => db.prepare('SELECT title,section,area,updated_at FROM drafts WHERE id=?').get(id);
  r = await agent('/api/agent/stories', { title: 'Sample agent draft, sent again', sourceUrl: 'https://example.org/sample-source' });
  check('the agent sends a draft in a hidden category again without losing it', (r.status === 200 || r.status === 201) && r.data.status === 'updated' && draftRow().area === 'schools', `${r.status} ${JSON.stringify(r.data)} ${JSON.stringify(draftRow())}`);
  r = await agent('/api/agent/stories', { title: 'Sample agent school story', body: 'A made-up body that is long enough to be accepted by the agent interface, twice over.', section: 'news', area: 'schools', author: 'Synthetic Author', sourceUrl: 'https://example.org/sample-school' });
  check('an old client may still name a hidden category', r.status === 201, JSON.stringify(r.data));
  r = await agent('/api/agent/stories', { title: 'Sample agent feature', body: 'A made-up body that is long enough to be accepted by the agent interface, twice over.', section: 'features', author: 'Synthetic Author', sourceUrl: 'https://example.org/sample-feature' });
  check('the agent needs no category where one is optional', r.status === 201, JSON.stringify(r.data));
  const editorSave = (extra = {}) => post(`/api/admin/drafts/${draftId}/save`, { version: String(draftRow().updated_at), title: 'Edited sample draft', section: 'news', area: draftRow().area, author: 'Synthetic Author', date: day(1), body: 'A made-up edited body.', ...extra });
  r = await editorSave();
  check('the editor saves a draft in a hidden category and it stays there', r.status === 200 && draftRow().area === 'schools' && draftRow().title === 'Edited sample draft', r.text);
  r = await post('/admin/bulk', [['action', 'editstory'], ['step', 'run'], ['slug', 'sample-school'], ['tick_date', '1'], ['e_date', day(2)]]);
  check('bulk edit leaves a hidden category in place', r.status === 200 && row('sample-school').area === 'schools' && db.prepare("SELECT date FROM stories WHERE slug='sample-school'").get().date === day(2), r.text.slice(0, 200));
  r = await studio('/api/publish', { newsletter: { name: 'Sample', issueDate: day(3) }, stories: [{ ref: 'a', title: 'Sample studio school story', author: 'Synthetic Author', section: 'news', area: 'schools', body: 'A made-up studio body.' }, { ref: 'b', title: 'Sample studio feature', author: 'Synthetic Author', section: 'features', body: 'A made-up studio body.' }] });
  check('Studio still publishes into a hidden category, and needs none where optional', r.status === 200, JSON.stringify(r.data));
  const feature = `${day(3)}-sample-studio-feature`;
  db.prepare("UPDATE stories SET area='testimonies', rev=rev+1 WHERE slug=?").run(feature);
  r = await studio('/api/publish', { newsletter: { name: 'Sample', issueDate: day(3) }, stories: [{ ref: 'b', title: 'Sample studio feature', author: 'Synthetic Author', section: 'features', body: 'A made-up studio body, again.' }] });
  check('a Studio republish without a category keeps the one an editor gave', r.status === 200 && row(feature).area === 'testimonies', JSON.stringify([r.data, row(feature)]));
  const folder = path.join(scratch, 'import'); fs.mkdirSync(folder);
  const md = (file, lines) => fs.writeFileSync(path.join(folder, `${file}.md`), `---\ntitle: ${file}\nauthor: Synthetic Author\ndate: ${day(20)}\n${lines}---\nA made-up archive story.\n`);
  md('sample-import-hidden', 'section: news\narea: schools\nadditionalSections: [youth, kids]\n');
  md('sample-import-feature', 'section: features\n');
  const importer = () => execFileSync(process.execPath, ['scripts/import-git-stories.mjs', '--dir', folder, '--apply'], { cwd: ROOT, env: { ...process.env, DATA_DIR: DATA }, encoding: 'utf8' });
  importer();
  check('the import script uses the saved definitions: hidden category accepted', row('sample-import-hidden')?.area === 'schools' && !!row('sample-import-feature'));
  db.prepare("UPDATE stories SET area='testimonies', rev=rev+1 WHERE slug='sample-import-feature'").run();
  const rev = () => db.prepare("SELECT rev FROM stories WHERE slug='sample-import-hidden'").get().rev, was = rev();
  await saveWith((l) => [l[3], l[0], l[1], l[2]]);
  const again = importer();
  check('after reordering sections a second import changes nothing and keeps an added category', rev() === was && row('sample-import-feature').area === 'testimonies' && /same\s+sample-import-hidden/.test(again) && /same\s+sample-import-feature/.test(again), again);
  r = await post('/admin/bulk', [['action', 'editstory'], ['step', 'run'], ['slug', 'sample-conference'], ['tick_section', '1'], ['e_section', 'features|']]);
  check('bulk edit can move a story to a section with optional categories and none', row('sample-conference').section === 'features' && row('sample-conference').area === null, r.text.slice(0, 200));

  /* ===================== versions, stale tabs ===================== */
  r = await post('/admin/sections', sectionFields(renamed().map((s) => (s.key === 'kids' ? { ...s, label: 'Typed In A Stale Tab' } : s)), 0, 'confirm'));
  check('a stale version is 409, keeps what was typed, keeps its old version and links to the current settings', r.status === 409 && r.text.includes('value="Typed In A Stale Tab"') && /name="version" value="0"/.test(r.text) && r.text.includes('href="/admin/sections" target="_blank"') && !stored().data.includes('Typed In'));
  check('so is a stale review', (await post('/admin/sections', sectionFields(renamed(), 1, 'review'))).status === 409);

  /* ===================== an unreadable row ===================== */
  const good = stored().data;
  db.prepare("UPDATE section_settings SET data='not json' WHERE id=1").run();
  await delay(1200);
  const broken = await get('/news/');
  check('an unreadable row shows the defaults, never an error', broken.status === 200 && broken.text.includes('>News<') && !broken.text.includes('Conference News') && (await get('/')).status === 200 && (await get('/admin/sections', 'admin')).status === 200);
  db.prepare("UPDATE drafts SET area='health-wellness' WHERE id=?").run(draftId);
  r = await editorSave({ area: 'health-wellness' });
  check('and a save keeps a stored category the definitions no longer list', r.status === 200 && draftRow().area === 'health-wellness', r.text);
  check('which the editor still offers as selected', /value="health-wellness"[^>]*selected/.test((await get(`/admin/drafts/${draftId}`, 'admin')).text));
  db.prepare('UPDATE section_settings SET data=? WHERE id=1').run(good);
  await delay(1200);

  /* ===================== the build never reads the database ===================== */
  const out = fs.mkdtempSync(path.join(ROOT, '.sections-build-'));
  execFileSync(process.execPath, [path.join(astro(), 'astro/bin/astro.mjs'), 'build', '--outDir', out], { cwd: ROOT, env: { ...process.env, DATA_DIR: DATA }, stdio: 'ignore' });
  const built = fs.readFileSync(path.join(out, 'client/submit/index.html'), 'utf8');
  fs.rmSync(out, { recursive: true, force: true });
  check('a build beside a database with saved sections writes the defaults', built.includes('Youth &amp; Pathfinders') && !built.includes('Young Adults'));

  /* ===================== the browser ===================== */
  if (!process.env.PLAYWRIGHT_ROOT) skip('the browser checks (no PLAYWRIGHT_ROOT)');
  else if (findPlaywright()) {
    const { chromium } = createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json'))('playwright');
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
    const context = async (options = {}, role) => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block', ...options });
      await ctx.route((url) => url.hostname !== 'localhost', (route) => route.abort());
      if (role) await ctx.setExtraHTTPHeaders({ Cookie: `__Host-imc_session=${sessions[role].token}` });
      return ctx;
    };
    let ctx = await context();
    let p = await ctx.newPage(); const errors = []; p.on('pageerror', (e) => errors.push(e.message));
    // Hold the menu request until the form has been filled in, as on a slow connection.
    let release; const held = new Promise((r2) => { release = r2; });
    await p.route('**/api/navigation', async (route) => { await held; await route.continue(); });
    await p.goto(`${BASE}/submit/`);
    await p.fill('#title', 'A typed headline'); await p.fill('#body', 'Typed words.'); await p.selectOption('#section', 'news'); await p.selectOption('#area', 'camp');
    check('the page is built with the default names', await p.locator('#section option[value=youth]').textContent() === 'Youth & Pathfinders');
    release(); await p.waitForFunction(() => document.querySelector('#section option[value=youth]')?.textContent === 'Young Adults');
    check('then shows the current ones, keeping typed text and choices', await p.inputValue('#title') === 'A typed headline' && await p.inputValue('#body') === 'Typed words.' && await p.inputValue('#section') === 'news' && await p.inputValue('#area') === 'camp' && await p.locator('#area option[value=camp]').textContent() === 'Camp Ground');
    check('closed sections and hidden categories are not offered', await p.locator('#section option[value=features]').count() === 0 && await p.locator('#area option[value=schools]').count() === 0 && await p.locator('#area option[value=health-wellness]').count() === 1);
    check('nothing is said when the choices still exist', !(await p.locator('#form-status').textContent()).trim());
    check('the footer lists the current names', (await p.locator('[data-chrome="sections"] ul').textContent()).includes('Young Adults'));
    await ctx.close();
    for (const [choice, area, words] of [['features', '', 'is no longer open'], ['news', 'schools', 'is no longer offered']]) {
      ctx = await context(); p = await ctx.newPage();
      let go; const wait = new Promise((r2) => { go = r2; });
      await p.route('**/api/navigation', async (route) => { await wait; await route.continue(); });
      await p.goto(`${BASE}/submit/`); await p.fill('#title', 'Kept'); await p.selectOption('#section', choice); if (area) await p.selectOption('#area', area);
      go(); await p.waitForFunction(() => document.querySelector('#form-status')?.textContent.trim());
      check(`a chosen ${area ? 'category' : 'section'} that is gone is said, and typed text stays`, (await p.locator('#form-status').textContent()).includes(words) && await p.inputValue('#title') === 'Kept');
      await ctx.close();
    }
    // Someone typing further down the page when a chosen category turns out to be gone, in a browser with and without
    // scroll anchoring: the field stays where it is on the screen.
    for (const [anchoring, width] of [[true, 390], [false, 390], [true, 1280], [false, 1280]]) {
      const at = `(${width}px, ${anchoring ? 'with' : 'without'} scroll anchoring)`;
      ctx = await context({ viewport: { width, height: 700 } }); p = await ctx.newPage();
      let later; const slow = new Promise((r2) => { later = r2; });
      await p.route('**/api/navigation', async (route) => { await slow; await route.continue(); });
      await p.goto(`${BASE}/submit/`);
      if (!anchoring) await p.addStyleTag({ content: '* { overflow-anchor: none !important; }' });
      await p.selectOption('#section', 'news'); await p.selectOption('#area', 'schools'); await p.focus('#body'); await p.keyboard.type('Typing');
      const top = () => p.evaluate(() => document.getElementById('body').getBoundingClientRect().top);
      const before = await top();
      later(); await p.waitForSelector('#choice-gone'); await delay(300);
      const moved = Math.abs(await top() - before);
      check(`what someone is typing in does not move when a choice has gone ${at}`, moved < 2 && await p.evaluate(() => document.activeElement.id === 'body'), moved);
      check(`the message is beside the Category field too, and tied to it ${at}`, (await p.locator('#area-field #choice-gone').textContent()).includes('“Schools” is no longer offered') && await p.getAttribute('#area', 'aria-describedby') === 'choice-gone');
      await p.selectOption('#area', 'camp');
      check(`both messages go once another category is chosen ${at}`, await p.locator('#choice-gone').count() === 0 && !(await p.locator('#form-status').textContent()).trim() && await p.getAttribute('#area', 'aria-describedby') === null);
      await ctx.close();
    }
    /* the editor: "None" is offered only where a category is optional */
    ctx = await context({}, 'admin'); p = await ctx.newPage();
    await p.goto(`${BASE}/admin/drafts/${draftId}`, { waitUntil: 'networkidle' });
    const none = () => p.evaluate(() => { const area = document.getElementById('f-area'); return { hidden: area.options[0].hidden, value: area.value }; });
    const choose = (key) => p.evaluate((k) => { const s = document.getElementById('f-section'); s.value = k; s.dispatchEvent(new Event('change', { bubbles: true })); }, key);
    await choose('features'); const optional = await none(); await choose('news'); const required = await none(); await choose('kids'); const without = await none();
    check('the editor offers "None" where a category is optional or there is none, not where one is required', !optional.hidden && optional.value === '' && required.hidden && required.value !== '' && !without.hidden, JSON.stringify([optional, required, without]));
    await ctx.close();
    ctx = await context(); p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`${BASE}/search/`, { waitUntil: 'networkidle' });
    check('the search page shows current names, descriptions and order', (await p.locator('#search-section option').allTextContents()).join() === 'All sections,Young Adults,Kids,Conference News,Features' && (await p.locator('.search-section-links strong').allTextContents()).join() === 'Young Adults,Kids,Conference News,Features' && (await p.locator('.search-section-blurb').allTextContents()).includes('Made-up <b>news</b> & "notes".'));
    check('no script errors on the public pages', !errors.length, errors.join('; '));
    await ctx.close();
    if (process.env.SHOTS) {
      fs.mkdirSync(process.env.SHOTS, { recursive: true });
      for (const width of [390, 1280]) {
        ctx = await context({ viewport: { width, height: 900 } }); p = await ctx.newPage();
        for (const [url, name] of [['/', 'home'], ['/news/', 'news'], ['/submit/', 'submit']]) {
          await p.goto(BASE + url, { waitUntil: 'networkidle' });
          await p.evaluate(() => document.querySelectorAll('img[loading=lazy]').forEach((i) => { i.loading = 'eager'; }));
          await p.screenshot({ path: path.join(process.env.SHOTS, `after-renamed-${name}-${width}.png`), fullPage: true, animations: 'disabled' });
        }
        await ctx.close();
      }
    }
    ctx = await context({ javaScriptEnabled: false }); p = await ctx.newPage();
    await p.goto(`${BASE}/submit/`);
    check('without JavaScript the form keeps the defaults', await p.locator('#section option[value=youth]').textContent() === 'Youth & Pathfinders' && await p.locator('#area-nojs option[value=camp]').count() === 1);
    await ctx.close();

    /* the dashboard page, without JavaScript and with a keyboard */
    ctx = await context({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } }, 'admin'); p = await ctx.newPage();
    await p.goto(`${BASE}/admin/sections`);
    await p.fill('input[name="label.kids"]', 'Children'); await p.getByRole('button', { name: 'Review changes' }).first().click();
    check('without JavaScript: review, then save', (await p.locator('.sections-changes').textContent()).includes('“Kids” is renamed to “Children”'));
    await p.getByRole('button', { name: 'Save these changes' }).click();
    check('without JavaScript: the change is saved', readableSections(stored().data).find((s) => s.key === 'kids').label === 'Children');
    await ctx.close();
    for (const width of [360, 390, 768, 1024, 1280]) {
      ctx = await context({ viewport: { width, height: 900 } }, 'admin'); p = await ctx.newPage();
      await p.goto(`${BASE}/admin/sections`);
      const measured = await p.evaluate(() => ({ wide: document.documentElement.scrollWidth > innerWidth, small: [...document.querySelectorAll('main button, main input[type=text], main textarea, main .sections-check')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.height < 43.5 || b.width < 43.5); }).length }));
      check(`${width}px: no sideways scrolling and every control at least 44px`, !measured.wide && !measured.small, JSON.stringify(measured));
      if (width === 390) {
        await p.fill('input[name="short.kids"]', 'Little ones'); await Promise.all([p.waitForNavigation(), p.getByRole('button', { name: 'Review changes' }).first().click()]);
        const focused = await p.evaluate(() => ({ id: document.activeElement?.id, text: document.activeElement?.textContent.trim() }));
        check('Review changes focuses the heading of the list, never an empty box', focused.id === 'review-title' && focused.text === 'Check these changes', JSON.stringify(focused));
        const edges = await p.locator('.sections-card .sections-actions button').evaluateAll((b) => b.map((e) => Math.round(e.getBoundingClientRect().left)));
        check('on a phone "Save these changes" and "Keep editing" line up or sit side by side', edges.length === 2 && (edges[0] === edges[1] || edges[1] > edges[0] + 100), JSON.stringify(edges));
        await p.goto(`${BASE}/admin/sections`);
      }
      if ((width === 390 || width === 1280) && process.env.AXE_JS) {
        for (const step of ['edit', 'review']) {
          if (step === 'review') { await p.fill('input[name="short.kids"]', 'Little ones'); await p.getByRole('button', { name: 'Review changes' }).first().click(); }
          await p.addScriptTag({ path: process.env.AXE_JS });
          const v = await p.evaluate(async () => (await axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })).violations.map((x) => `${x.id} ${x.nodes[0]?.target}`));
          check(`${width}px ${step}: axe finds nothing`, !v.length, v.join('; '));
          if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); await p.screenshot({ path: path.join(process.env.SHOTS, `admin-sections-${step}-${width}.png`), fullPage: true }); }
        }
      }
      await ctx.close();
    }
    ctx = await context({}, 'admin'); p = await ctx.newPage();
    await p.goto(`${BASE}/admin/sections`);
    const versionBefore = stored().version;
    await p.focus('#act-kids-down'); await Promise.all([p.waitForNavigation(), p.keyboard.press('Enter')]);
    await p.waitForFunction(() => document.activeElement?.id?.startsWith('act-kids-'));
    check('by keyboard: moving a section keeps focus on it', await p.locator('#staged-status').textContent().then((t) => t.includes('Moved Children')));
    await p.focus('input[name="label.kids"]'); await Promise.all([p.waitForNavigation(), p.keyboard.press('Enter')]);
    check('Enter in a field reviews, it never moves or saves', (await p.locator('.sections-changes').count() === 1 || (await p.locator('.sections-status').textContent()).includes('Nothing is different')) && stored().version === versionBefore);
    await ctx.close();
    await browser.close(); browser = null;
  }

  /* ===================== long unbroken names ===================== */
  if (process.env.PLAYWRIGHT_ROOT && findPlaywright()) {
    const { chromium } = createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json'))('playwright');
    const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
    const keep = current();
    await saveWith((l) => { const n = l.find((s) => s.key === 'news'); n.label = 'Wm'.repeat(20); n.blurb = 'W'.repeat(200); n.areas.find((a) => a.key === 'camp').label = 'Mw'.repeat(20); });
    const p = await b.newPage({ viewport: { width: 360, height: 800 } });
    const wide = [];
    for (const url of ['/news/', '/news/camp/']) { await p.goto(BASE + url); const over = await p.evaluate(() => [...document.querySelectorAll('.page-head, .page-head *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5 || e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => e.tagName + '.' + e.className)); if (over.length) wide.push(`${url} ${over.join()}`); }
    check('360px: long unbroken section and category names wrap inside the section page heading and chips', !wide.length, wide.join('; '));
    await b.close();
    await saveWith(() => keep);
  }

  /* ===================== two saves at once ===================== */
  {
    const hold = path.join(scratch, 'hold');
    await stop(server);
    server = start(ROOT, 0, DATA, 'racer-a', { STORY_SYNC_TEST: '1', SECTIONS_TEST_SAVE_HOLD: hold });
    const other = start(ROOT, 3, DATA, 'racer-b'); check('two processes start on one data folder', await server.ready && await other.ready);
    const kept = current(), named = (label) => current().map((s) => (s.key === 'kids' ? { ...s, label } : s));
    // One process is held between the page's version check and its save while the other saves the same version.
    let v = stored().version, count = audits().length;
    fs.writeFileSync(hold, '');
    const slow = post('/admin/sections', sectionFields(named('Held Save'), v, 'confirm'));
    await delay(400);
    const quick = await post('/admin/sections', sectionFields(named('Quick Save'), v, 'confirm'), 'admin', {}, at(3));
    fs.unlinkSync(hold);
    const late = await slow;
    check('a save that was overtaken after its page check is refused inside the transaction', quick.status === 200 && late.status === 409 && stored().version === v + 1 && audits().length === count + 1 && stored().data.includes('Quick Save'), `${quick.status} ${late.status} ${stored().version - v}`);
    const rounds = [];
    for (let round = 0; round < 20; round++) {
      v = stored().version; count = audits().length;
      const lists = [0, 1, 2, 3].map((i) => named(`Round ${round} save ${i}`));
      const answers = await Promise.all(lists.map((list, i) => post('/admin/sections', sectionFields(list, v, 'confirm'), 'admin', {}, i % 2 ? at(3) : BASE)));
      const statuses = answers.map((a) => a.status).sort().join();
      if (statuses !== '200,409,409,409' || stored().version !== v + 1 || audits().length !== count + 1) rounds.push(`round ${round}: ${statuses} versions ${stored().version - v} audits ${audits().length - count}`);
    }
    check('20 rounds of four saves of one version on two processes: one 200, three 409, one version step and one audit entry', !rounds.length, rounds.join('; '));
    await saveWith(() => kept);
    await stop(other);
  }

  /* ===================== back to the earlier build, and forward again ===================== */
  if (oldRoot) {
    const before2 = contentDump(), settings = stored().data;
    await stop(server);
    db.close();
    const old = start(oldRoot, 1, DATA, 'rollback'); check('rollback: the earlier build starts on the changed data', await old.ready);
    db = openDatabase(DATA);
    const pages = [];
    for (const url of ['/', '/news/', '/news/schools/', '/features/', '/stories/sample-school/', `/stories/${feature}/`, '/stories.json', '/rss.xml']) pages.push([url, (await get(url, null, OLD)).status]);
    check('rollback: public pages work and show the default names; added categories have no page there', pages.every(([, s]) => s === 200) && (await get('/news/', null, OLD)).text.includes('>News<') && (await get('/news/health-wellness/', null, OLD)).status === 404, JSON.stringify(pages));
    check('rollback: nothing was rewritten by reading', contentDump() === before2);
    // A draft in an added category, saved in the earlier build, loses it; its History gives it back afterwards.
    const lost = db.prepare('SELECT updated_at FROM drafts WHERE id=?').get(draftId);
    db.prepare("UPDATE drafts SET area='health-wellness' WHERE id=?").run(draftId);
    const saveOld = await post(`/api/admin/drafts/${draftId}/save`, { version: String(lost.updated_at), title: 'Saved while rolled back', section: 'news', area: 'health-wellness', author: 'Synthetic Author', date: day(1), body: 'A made-up body saved there.' }, 'admin', {}, OLD);
    check('rollback: saving such a draft there clears its category, as STORAGE.md warns', saveOld.status === 200 && draftRow().area === '', `${saveOld.status} ${draftRow().area}`);
    await stop(old);
    server = start(ROOT, 0, DATA, 'forward'); check('forward again: this build starts', await server.ready);
    check('forward again: the saved definitions are still in force', stored().data === settings && (await get('/news/')).text.includes('Conference News') && (await get('/news/health-wellness/')).status === 200);
    const history = JSON.parse((await get(`/api/admin/drafts/${draftId}/revisions`, 'admin')).text);
    const restored = history.revisions?.length ? await post(`/api/admin/drafts/${draftId}/revisions`, { version: String(draftRow().updated_at), revisionId: String(history.revisions[0].id) }) : null;
    check('forward again: restoring the earlier version from History gives the category back', restored?.status === 200 && draftRow().area === 'health-wellness', `${restored?.status} ${restored?.text} ${draftRow().area} ${JSON.stringify(history).slice(0, 200)}`);
  }
  if (failed.length) assert.fail(`${failed.length} checks failed`);
  console.log(`\n${checks} checks passed.${notes.length ? ` ${notes.length} group(s) skipped.` : ''}`);
} catch (err) {
  console.error(logs.join('').slice(-3000));
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  for (const s of servers) if (s.exitCode === null) s.kill();
  try { db?.close(); } catch { /* closed */ }
  fs.rmSync(scratch, { recursive: true, force: true });
}
