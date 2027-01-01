// Issue #188, part 1: every reader of stored data tolerates a section key this version has no definition for (a newer
// version added it, and the site was rolled back). Nothing fails, nothing is dropped by a save, clients still may not send
// such a key, and nobody gains a right from it. With only known keys nothing changes. Real servers on throwaway
// DATA_DIRs, synthetic data only. Run `npm run build` first.
//   BASE_REF    the release before this (default 2e65bca); BASE_ROOT an already built checkout of it. Without either the
//               identity check SKIPS with a line saying so.
//   SERVE_ROOT  serve a different build (used to show that these checks fail without the change).
//   Browser checks need PLAYWRIGHT_ROOT and CHROMIUM_PATH; AXE_JS; SHOTS=<dir>.
//   PORT (default 6410; uses +1). KEEP_GOING=1 reports every failure instead of stopping at the first.
import { withoutSearchDetails } from './without-search-details.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { DEFAULT_SECTIONS } from '../src/lib/site.ts';
import { sectionsJson, sectionsJsonKeeping, sectionInputs } from '../src/lib/section-settings.ts';
import { keepUnknownBlocks, normalizeHomepageBlocks, defaultBlocks } from '../src/lib/homepage-layout.ts';
import { parseAdditionalSections, normalizeAdditionalSections } from '../src/lib/sections.ts';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd(), SERVE = process.env.SERVE_ROOT || ROOT, PORT = Number(process.env.PORT || 6410);
const at = (n) => `http://localhost:${PORT + n}`;
const BASE = at(0), OLD = at(1);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-unknown-'));
const DATA = path.join(scratch, 'data');
const AGENT = 'synthetic-agent-token-0123456789abcdef-unknown', STUDIO = 'synthetic-studio-token-0123456789abcdef-unknown';
let checks = 0, db; const servers = [], logs = [], failed = [], notes = [];
const check = (name, ok, info = '') => {
  if (ok) { checks++; console.log('PASS ' + name); return; }
  console.log(`FAIL ${name}${info ? `\n     ${String(info).slice(0, 600)}` : ''}`);
  if (process.env.KEEP_GOING) { failed.push(name); return; }
  assert.fail(name);
};
const skip = (why) => { console.log(`SKIPPED: ${why}`); notes.push(why); };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => createHash('sha256').update(s).digest('hex');
const DAY = 86400000, now = Date.now(), day = (n) => new Date(now - n * DAY).toISOString().slice(0, 10);
const J = (v) => JSON.stringify(v) ?? 'undefined';

/* ===================== rules ===================== */
{
  const attempt = (f) => { try { return J(f()); } catch (e) { return `threw ${e.message}`; } };
  check('a stored list keeps unknown keys after the known ones', attempt(() => parseAdditionalSections('["mission","kids","columns","youth","mission"]', 'news')) === J(['features', 'youth', 'kids', 'mission']));
  check('a stored list never throws, whatever is in it', ['nonsense', '{"a":1}', '[1,null,"A B","../x"]', null, undefined, 7].every((v) => attempt(() => parseAdditionalSections(v)) === '[]'));
  check('what a client sends is still refused', attempt(() => normalizeAdditionalSections(['mission'])).startsWith('threw'));
  const D = DEFAULT_SECTIONS;
  check('a save with nothing unknown stored writes exactly what it wrote before', sectionsJsonKeeping(sectionsJson(D), D) === sectionsJson(D) && sectionsJsonKeeping(undefined, D) === sectionsJson(D) && sectionsJsonKeeping('broken', D) === sectionsJson(D));
  const stored = JSON.parse(sectionsJson(D));
  stored.sections.splice(1, 0, { key: 'mission', label: 'Mission', later: [1] });
  stored.sections[0].later = 'kept'; stored.later = true;
  const kept = JSON.parse(sectionsJsonKeeping(J(stored), D));
  check('a save keeps an unknown section in its place, unknown fields and all', kept.sections[1].key === 'mission' && J(kept.sections[1].later) === '[1]' && kept.sections[0].later === 'kept' && kept.later === true && kept.sections.length === 5, J(kept).slice(0, 300));
  const layout = [{ key: 'intro', visible: true }, { key: 'rail-aaaaaaaa', visible: false, section: 'mission' }, { key: 'poll', visible: true }, ...defaultBlocks().slice(1)];
  const next = normalizeHomepageBlocks(defaultBlocks().filter((b) => b.key !== 'rail-kids'));
  const merged = keepUnknownBlocks(layout, next);
  check('a home page save keeps unknown rails and blocks where they were, and still removes a known rail', J(merged.slice(0, 3).map((b) => b.key)) === J(['intro', 'rail-aaaaaaaa', 'poll']) && !merged.some((b) => b.key === 'rail-kids') && merged.length === next.length + 2, J(merged.map((b) => b.key)));
  check('a home page save with nothing unknown is unchanged', J(keepUnknownBlocks(defaultBlocks(), next)) === J(next) && J(keepUnknownBlocks(undefined, next)) === J(next));
}

/* ===================== servers ===================== */
function start(root, n, dataDir, label) {
  const server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: root, env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT + n), DATA_DIR: dataDir, SITE_URL: at(n), AUTH_SECRET: 'synthetic-unknown-auth-' + 's'.repeat(40), AGENT_API_TOKEN: AGENT, PUBLISH_TOKEN: STUDIO, SUBMIT_RATE_LIMIT: '1000', TRUST_PROXY: 'true', TURNSTILE_SECRET_KEY: '', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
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
const stop = async (s) => { if (s.exitCode !== null || s.signalCode !== null) return; const gone = new Promise((r) => s.once('exit', r)); s.kill(); await gone; };

const sessions = {};
const MISSION_DEF = { key: 'mission', label: 'Mission', short: 'Mission', blurb: 'Made-up mission stories.', submittable: true, later: 'kept' };
/** `unknown` false: the same site with only known keys (for the identity check). */
function seed(dir, unknown) {
  db = openDatabase(dir); runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  const run = (sql, ...v) => db.prepare(sql).run(...v);
  run('INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?)', 'git_adopted_at', String(now), now);
  const ids = {};
  for (const [key, role, access, sections] of [['admin', 'admin', 'full', []], ['editor', 'editor', 'full', []], ['section', 'editor', 'section', unknown ? ['mission', 'news'] : ['news']], ['only', 'editor', 'section', unknown ? ['mission'] : ['kids']]]) {
    const id = Number(run("INSERT INTO users(email,name,role,access,status,created_at,updated_at) VALUES(?,?,?,?,'active',?,?)", `${key}@synthetic.invalid`, `Synthetic ${key}`, role, access, now, now).lastInsertRowid);
    ids[key] = id;
    for (const s of sections) run('INSERT INTO user_sections(user_id,section) VALUES(?,?)', id, s);
    const token = randomBytes(32).toString('base64url');
    run('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed,fresh_at) VALUES(?,?,?,?,?,1,?)', sha(token), id, now, now, now + 3 * 3600000, now);
    sessions[key] = { id, token };
  }
  run("INSERT INTO newsletter_issues(number,date,title,headline,created_at,updated_at) VALUES(1,?,'A sample issue','A sample headline',?,?)", day(3), now, now);
  const X = unknown ? 'mission' : 'features';
  let n = 0;
  const story = (slug, section, area, extra, more = {}) => run(`INSERT INTO stories(slug,title,dek,section,area,author,church,date,body,featured,draft,status,source,published_at,updated_at,additional_sections,newsletter_issue,announcement)
    VALUES(?,?,?,?,?,'Synthetic Author','Synthetic Church',?,?,?,0,'live','editor',?,?,?,?,?)`, slug, `Title ${slug}`, 'A made-up summary.', section, area, day(++n), 'A made-up paragraph of this sample story, long enough to publish. '.repeat(5), more.featured ?? 0, now - n * DAY, now, J(extra), more.issue ?? null, more.announcement ? J(more.announcement) : null);
  story('sample-mission', X, unknown ? 'abroad' : '', ['kids'], { featured: 1, issue: 1 });
  story('sample-news', 'news', 'camp', [], { issue: 1 });
  story('sample-shared', 'news', 'schools', [X], { issue: 1 });
  story('sample-second', X, '', []);
  story('sample-event', X, '', [], { announcement: { kind: 'event', eventDate: day(-9), location: 'Sample Hall', links: [] } });
  const draft = (title, section, area, extra, more = {}) => Number(run("INSERT INTO drafts(status,source,title,section,area,author,church,date,body,additional_sections,created_at,updated_at,created_by,updated_by,assignee_id) VALUES(?,?,?,?,?,'Synthetic Author','Synthetic Church',?,?,?,?,?,?,?,?)",
    more.status ?? 'in_review', more.source ?? 'editor', title, section, area, day(1), 'A made-up paragraph of this sample draft, long enough to publish. '.repeat(5), J(extra), now, now, more.by ?? ids.admin, more.by ?? ids.admin, more.assignee ?? null).lastInsertRowid);
  ids.mission = draft('Sample mission draft', X, unknown ? 'abroad' : '', [], { assignee: ids.section });
  ids.shared = draft('Sample shared draft', 'news', 'camp', [X]);
  ids.restore = draft('Sample restore draft', X, '', ['youth']);
  ids.bulk = draft('Sample bulk draft', X, '', [X === 'mission' ? 'outreach' : 'youth']);
  ids.unfiled = draft('Sample unfiled draft', '', '', []);
  run('INSERT INTO homepage_layout(id,version,blocks,design,updated_at) VALUES(1,1,?,?,?)', J([{ key: 'intro', visible: true }, { key: 'featured', visible: true }, { key: 'hero', visible: true }, ...(unknown ? [{ key: 'rail-aaaaaaaa', visible: true, section: 'mission' }] : []), { key: 'latest_issue', visible: true }, { key: 'topics', visible: true }]), 'classic', now);
  run('INSERT INTO site_navigation(id,version,items,updated_at) VALUES(1,1,?,?)', J([{ id: 'home', label: 'Latest', href: '/', visible: true }, { id: 'mine', label: 'Mission', href: '/mission/', visible: true }]), now);
  const defs = JSON.parse(sectionsJson(DEFAULT_SECTIONS));
  if (unknown) defs.sections.push(MISSION_DEF);
  run('INSERT INTO section_settings(id,version,data,updated_at) VALUES(1,1,?,?)', J(defs), now);
  return ids;
}

const headers = (role, base) => (role ? { Cookie: `__Host-imc_session=${sessions[role].token}`, Origin: base } : {});
const get = async (url, role, base = BASE, extra = {}) => {
  let status = 0;
  try {
    const res = await fetch(base + url, { redirect: 'manual', headers: { ...headers(role, base), ...extra } });
    status = res.status;
    return { status, text: await res.text(), location: res.headers.get('location') };
  } catch { return { status: -status, text: '', location: null }; } // negative: the response broke off part way
};
const post = async (url, fields, role = 'admin', extra = {}) => { const res = await fetch(BASE + url, { method: 'POST', redirect: 'manual', headers: { ...headers(role, BASE), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', ...extra }, body: new URLSearchParams(fields) }); return { status: res.status, text: await res.text(), location: res.headers.get('location') }; };
const page = (url, fields, role = 'admin') => post(url, fields, role, { Accept: 'text/html' });
const api = async (url, body, token) => { const res = await fetch(BASE + url, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: J(body) } : {}) }); return { status: res.status, data: await res.json().catch(() => ({})) }; };
const one = (sql, ...v) => db.prepare(sql).get(...v);
/** A row with its extra sections as one list: a later release keeps the keys beyond the original four in a second column. */
const listed = (r) => (r ? { ...r, extra: J([...JSON.parse(r.additional_sections), ...JSON.parse(r.extra_sections ?? '[]')]) } : r);
const draftRow = (id) => { const r = listed(one('SELECT * FROM drafts WHERE id=?', id)); return r && { ...r, version: r.updated_at }; };
const storyRow = (slug) => listed(one('SELECT * FROM stories WHERE slug=?', slug));
/** What the editor form posts for a draft row, changed by `change`. */
const form = (id, change = {}) => {
  const r = draftRow(id);
  const f = [['version', String(r.version)], ['title', change.title ?? r.title], ['section', change.section ?? r.section], ['area', change.area ?? r.area], ['author', 'Synthetic Author'], ['date', day(1)], ['body', 'A made-up paragraph saved in the editor, long enough to publish. '.repeat(5)], ['additionalSectionsPresent', '1']];
  for (const k of change.extra ?? []) f.push(['additionalSections', k]);
  return f;
};
const save = (id, change, role = 'admin') => post(`/api/admin/drafts/${id}/save`, form(id, change), role);
const bad = () => [...new Set(logs.join('').split('\n').filter((l) => /TypeError|\[ERROR\]|could not read|Additional sections must|uncaught/i.test(l)).map((l) => l.trim().slice(0, 200)))];
/** The body as JSON, or {} when it is something else (an error page). */
const parsed = (r) => { try { return JSON.parse(r.text); } catch { return {}; } };
const complete = (r) => r.status === 200 && r.text.includes('</html>');

/** A build of the release before this, or why there is none. */
function baseBuild() {
  if (process.env.BASE_ROOT) return { root: process.env.BASE_ROOT };
  const ref = process.env.BASE_REF || '2e65bca';
  const dir = path.join(scratch, 'base'); fs.mkdirSync(dir);
  try { execFileSync('sh', ['-c', 'git archive "$1" -o "$2/base.tar" && tar -x -f "$2/base.tar" -C "$2"', 'sh', ref, dir], { cwd: ROOT, stdio: 'ignore' }); } catch { return { why: `${ref} is not in this checkout` }; }
  let m = ROOT; while (!fs.existsSync(path.join(m, 'node_modules/astro')) && path.dirname(m) !== m) m = path.dirname(m);
  fs.symlinkSync(path.join(m, 'node_modules'), path.join(dir, 'node_modules'));
  execFileSync(process.execPath, [path.join(m, 'node_modules/astro/bin/astro.mjs'), 'build'], { cwd: dir, stdio: 'ignore' });
  return { root: dir };
}

try {
  const ids = seed(DATA, true);
  let server = start(SERVE, 0, DATA, 'new'); check('the server starts', await server.ready);

  /* ---------- public pages and feeds ---------- */
  const PUBLIC = ['/', '/news/', '/news/schools/', '/features/', '/kids/', '/stories/sample-mission/', '/stories/sample-second/', '/stories/sample-event/', '/stories/sample-news/', '/stories/sample-shared/', '/announcements/', '/issues/', '/issues/1/', '/submit/', '/search/'];
  const pages = {};
  for (const url of PUBLIC) pages[url] = await get(url);
  const broken = PUBLIC.filter((u) => !complete(pages[u]));
  check(`${PUBLIC.length} public pages answer 200 and are complete`, !broken.length, broken.map((u) => `${u} ${pages[u].status} ${pages[u].text.length}`).join(', '));
  check('no public page links to the unknown section as a section page', PUBLIC.filter((u) => u.startsWith('/stories/')).every((u) => !/<main[\s\S]*href="\/mission\/[\s\S]*<\/main>/.test(pages[u].text)));
  check('its story page has its text and title, a Home crumb and no empty section name', pages['/stories/sample-mission/'].text.includes('A made-up paragraph of this sample story') && /article-breadcrumb[^>]*>\s*<a[^>]*href="\/"[^>]*>Home<\/a>\s*<\/nav>/.test(pages['/stories/sample-mission/'].text), /article-breadcrumb[\s\S]{0,200}/.exec(pages['/stories/sample-mission/'].text)?.[0]);
  check('the featured panel names no missing section', pages['/'].text.includes('Title sample-mission') && !/Featured story ·\s*</.test(pages['/'].text));
  check('the issue lists it in its contents, without a section name', /issue-contents[\s\S]*More stories[\s\S]*sample-mission[\s\S]*<\/nav>/.test(pages['/issues/1/'].text));
  check('the section page of the unknown key is an ordinary 404', (await get('/mission/')).status === 404 && (await get('/mission/page/2/')).status === 404);
  const feed = await get('/stories.json'), rss = await get('/rss.xml');
  const item = parsed(feed).stories?.find((s) => s.slug === 'sample-mission' || s.url?.includes('sample-mission'));
  check('the JSON feed carries the story under its stored section with a neutral name', feed.status === 200 && item?.section === 'mission' && item?.sectionLabel === 'Stories', J(item).slice(0, 300));
  check('feeds list unknown extra sections nowhere', !parsed(feed).stories?.some((s) => s.additionalSections?.includes('mission')));
  check('the RSS feed works and links to the story', rss.status === 200 && rss.text.includes('/stories/sample-mission/') && !rss.text.includes('<category>mission'));
  const search = parsed(await get('/api/search?q=sample'));
  check('search finds it, and refuses the unknown key as a filter', search.ok && search.results?.some((h) => h.slug === 'sample-mission') && (await get('/api/search?q=sample&section=mission')).status === 400);
  const list = await api('/api/stories?limit=100', null, STUDIO);
  check('the Studio list works and offers no unknown extra section', list.status === 200 && list.data.stories?.some((s) => s.id === 'sample-shared' && !(s.additionalSections ?? []).includes('mission')), J(list).slice(0, 300));
  check('the Studio list refuses the unknown key as a filter', (await api('/api/stories?section=mission', null, STUDIO)).status === 400);

  /* ---------- the dashboard ---------- */
  const ADMIN = ['/admin', '/admin/announcements', '/admin/events', '/admin/published', '/admin/calendar', '/admin/my-work', '/admin/homepage', '/admin/navigation', '/admin/sections', '/admin/appearance', '/admin/editors', '/admin/issues', '/admin/media', `/admin/drafts/${ids.mission}`, `/admin/drafts/${ids.shared}`, `/admin/drafts/${ids.mission}/publish`, `/admin/drafts/${ids.mission}/notes`];
  for (const role of ['admin', 'editor', 'section', 'only']) {
    const failures = [];
    for (const url of ADMIN) {
      const r = await get(url, role);
      const allowed = [200, 303, 403, ...(role === 'section' || role === 'only' ? [404] : [])];
      if (!allowed.includes(r.status) || (r.status === 200 && !complete(r))) failures.push(`${url} ${r.status}`);
    }
    check(`dashboard pages load completely for ${role}`, !failures.length, failures.join(', '));
  }
  const editor = await get(`/admin/drafts/${ids.mission}`, 'admin');
  check('the editor says the section is unknown and keeps it selected, with its category', /<option value="mission" selected[^>]*>Unknown section “mission”/.test(editor.text) && /a section this version of the site does not know/.test(editor.text) && /<option value="abroad" data-section="mission" selected/.test(editor.text), /id="f-section"[\s\S]{0,300}/.exec(editor.text)?.[0]);
  check('the editor mentions an unknown additional section', /Also listed under “mission”/.test((await get(`/admin/drafts/${ids.shared}`, 'admin')).text));

  /* ---------- permissions never widen ---------- */
  check('a section editor cannot open a draft in the unknown section, even when assigned to it', (await get(`/admin/drafts/${ids.mission}`, 'section')).status === 404 && (await get(`/admin/drafts/${ids.mission}`, 'only')).status === 404);
  check('nor save it', (await save(ids.mission, { title: 'Forged' }, 'section')).status === 404 && draftRow(ids.mission).title === 'Sample mission draft');
  // The section editor is assigned to the mission draft and holds a row for that section: the list must say the draft needs
  // a new owner, and a draft with a known section of theirs must not.
  db.prepare('UPDATE drafts SET assignee_id=? WHERE id=?').run(sessions.section.id, ids.shared);
  const owners = await get('/admin?assigned=needs_owner', 'admin');
  check('an assignment to an unknown section counts as needing a new owner', owners.status === 200 && owners.text.includes('Sample mission draft') && !owners.text.includes('Sample shared draft'), `${owners.status} ${owners.text.includes('Sample mission draft')} ${owners.text.includes('Sample shared draft')}`);
  db.prepare('UPDATE drafts SET assignee_id=NULL WHERE id=?').run(ids.shared);
  check('a section editor with only an unknown section is a Contributor', (await get('/admin/published', 'only')).status === 403);

  /* ---------- a section editor's bulk edit ---------- */
  const theirs = Number(db.prepare("INSERT INTO drafts(status,source,title,section,area,author,date,body,additional_sections,created_at,updated_at,created_by,updated_by) VALUES('in_review','editor','Sample section draft','news','camp','Synthetic Author',?,'A made-up paragraph of this sample draft.','[\"mission\",\"outreach\"]',?,?,?,?)").run(day(1), now, now, ids.admin, ids.admin).lastInsertRowid);
  let b = await page('/admin/bulk', [['action', 'edit'], ['step', 'run'], ['id', String(theirs)], [`v_${theirs}`, String(draftRow(theirs).version)], ['tick_date', '1'], ['e_date', day(5)], ['tick_add', '1'], ['e_add', 'kids']], 'section');
  check('a section editor’s bulk edit of a draft keeps its unknown sections and adds nothing outside theirs', b.status === 200 && draftRow(theirs).extra === J(['mission', 'outreach']) && one('SELECT date FROM drafts WHERE id=?', theirs).date === day(5), `${b.status} ${J(draftRow(theirs))}`);
  b = await page('/admin/bulk', [['action', 'editstory'], ['step', 'run'], ['slug', 'sample-shared'], ['slug', 'sample-mission'], ['tick_date', '1'], ['e_date', day(6)]], 'section');
  check('their bulk edit of a live story keeps its unknown section, and cannot touch a story filed under one', b.status === 200 && storyRow('sample-shared').date === day(6) && storyRow('sample-shared').extra === J(['mission']) && storyRow('sample-mission').date !== day(6) && !b.text.includes('Title sample-mission'), `${b.status} ${J(storyRow('sample-shared'))} ${J(storyRow('sample-mission'))}`);
  b = await page('/admin/bulk', [['action', 'edit'], ['step', 'run'], ['id', String(ids.mission)], [`v_${ids.mission}`, String(draftRow(ids.mission).version)], ['tick_date', '1'], ['e_date', day(6)]], 'section');
  check('nor a draft filed under one', one('SELECT date FROM drafts WHERE id=?', ids.mission).date !== day(6) && !b.text.includes('Sample mission draft'), `${b.status}`);
  check('the Editors page says what else a section editor holds', /data-unknown-sections[^>]*>Also holds: mission \(not known to this version\)/.test((await get('/admin/editors', 'admin')).text));
  const unfiled = (await api('/api/stories?limit=100', null, STUDIO)).data.drafts?.find((d) => d.title === 'Sample unfiled draft');
  check('the Studio list gives a draft with no section no section name', unfiled && unfiled.sectionLabel === '', J(unfiled).slice(0, 300));

  /* ---------- saving keeps what is unknown ---------- */
  let r = await save(ids.mission, { title: 'Renamed mission draft', area: '' });
  check('saving other fields keeps the unknown section and its category', r.status === 200 && draftRow(ids.mission).title === 'Renamed mission draft' && draftRow(ids.mission).section === 'mission' && draftRow(ids.mission).area === 'abroad', `${r.status} ${r.text.slice(0, 200)} ${J(draftRow(ids.mission))}`);
  r = await save(ids.shared, { extra: ['kids'] });
  check('changing additional sections keeps the unknown one', r.status === 200 && draftRow(ids.shared).extra === J(['kids', 'mission']), `${r.status} ${draftRow(ids.shared).extra}`);
  r = await save(ids.shared, { extra: ['kids', 'outreach'] });
  check('a client cannot add an unknown additional section', r.status === 400 && draftRow(ids.shared).extra === J(['kids', 'mission']), `${r.status} ${draftRow(ids.shared).extra}`);
  r = await save(ids.shared, { section: 'mission' });
  check('a client cannot choose an unknown primary section', r.status === 400 && draftRow(ids.shared).section === 'news', `${r.status}`);
  r = await save(ids.mission, { section: 'outreach' });
  check('nor another unknown one over a stored unknown one', r.status === 400 && draftRow(ids.mission).section === 'mission', `${r.status}`);
  r = await post(`/api/admin/drafts/${ids.mission}/publish`, [['version', String(draftRow(ids.mission).version)], ['confirm', 'yes']], 'admin', { Accept: 'text/html' });
  check('it cannot be published while the section is unknown, and says why', r.location?.includes('e=section_unknown') && draftRow(ids.mission).status === 'in_review', `${r.status} ${r.location}`);
  r = await post(`/api/admin/drafts/${ids.shared}/publish`, [['version', String(draftRow(ids.shared).version)], ['confirm', 'yes']], 'admin', { Accept: 'text/html' });
  const published = listed(one("SELECT * FROM stories WHERE slug=(SELECT slug FROM drafts WHERE id=?)", ids.shared));
  check('a draft with an unknown additional section publishes, and the story keeps it', r.location?.includes('n=published') && published?.extra === J(['kids', 'mission']), `${r.location} ${J(published)}`);

  /* revisions: the restore draft was in mission with youth; move it away, then restore */
  r = await save(ids.restore, { section: 'news', area: 'camp', extra: [] });
  check('a draft in an unknown section can be moved to a known one', r.status === 200 && draftRow(ids.restore).section === 'news' && draftRow(ids.restore).area === 'camp', `${r.status} ${r.text.slice(0, 200)}`);
  const revisions = parsed(await get(`/api/admin/drafts/${ids.restore}/revisions`, 'admin')).revisions ?? [];
  r = await post(`/api/admin/drafts/${ids.restore}/revisions`, [['version', String(draftRow(ids.restore).version)], ['revisionId', String(revisions[0]?.id)]]);
  check('an earlier version filed under the unknown section can be restored', r.status === 200 && draftRow(ids.restore).section === 'mission' && draftRow(ids.restore).extra === J(['youth']), `${r.status} ${r.text.slice(0, 200)} ${J(draftRow(ids.restore))}`);

  /* bulk edit, drafts and live stories */
  r = await page('/admin/bulk', [['action', 'edit'], ['step', 'run'], ['id', String(ids.bulk)], [`v_${ids.bulk}`, String(draftRow(ids.bulk).version)], ['tick_add', '1'], ['e_add', 'kids']]);
  check('bulk edit of a draft keeps both unknown keys', r.status === 200 && draftRow(ids.bulk).section === 'mission' && draftRow(ids.bulk).extra === J(['kids', 'outreach']), `${r.status} ${J(draftRow(ids.bulk))}`);
  r = await page('/admin/bulk', [['action', 'editstory'], ['step', 'run'], ['slug', 'sample-mission'], ['slug', 'sample-shared'], ['tick_date', '1'], ['e_date', day(7)]]);
  check('bulk edit of live stories keeps their unknown sections', r.status === 200 && storyRow('sample-mission').date === day(7) && storyRow('sample-mission').section === 'mission' && storyRow('sample-mission').area === 'abroad' && storyRow('sample-shared').extra === J(['mission']), `${r.status} ${J(storyRow('sample-mission'))} ${J(storyRow('sample-shared'))}`);
  r = await page('/admin/bulk', [['action', 'editstory'], ['step', 'run'], ['slug', 'sample-second'], ['tick_section', '1'], ['e_section', 'features|']]);
  check('bulk edit can move a live story out of the unknown section', storyRow('sample-second').section === 'features', `${r.status} ${J(storyRow('sample-second'))}`);

  /* a live story: open, then unpublish another */
  r = await post('/api/admin/stories/edit', [['slug', 'sample-mission']], 'admin', { Accept: 'text/html' });
  const opened = listed(one("SELECT * FROM drafts WHERE slug='sample-mission'"));
  check('a live story in an unknown section can be opened for editing, section kept', /\/admin\/drafts\/\d+/.test(r.location ?? '') && opened?.section === 'mission' && opened?.area === 'abroad', `${r.status} ${r.location} ${J(opened)}`);
  r = await post('/api/admin/stories/unpublish', [['slug', 'sample-event']], 'admin', { Accept: 'text/html' });
  check('a live story in an unknown section can be unpublished', storyRow('sample-event').status === 'unpublished' && storyRow('sample-event').section === 'mission', `${r.status} ${r.location}`);

  /* ---------- settings saves ---------- */
  const row = () => one('SELECT version,data FROM section_settings WHERE id=1');
  const inputs = sectionInputs(DEFAULT_SECTIONS);
  inputs[0].blurb = 'A changed description.';
  const fields = [['version', String(row().version)], ['page_user', String(sessions.admin.id)], ['action', 'confirm']];
  for (const s of inputs) { fields.push(['section', s.key], [`label.${s.key}`, s.label], [`short.${s.key}`, s.short], [`blurb.${s.key}`, s.blurb]); if (s.submittable) fields.push([`submittable.${s.key}`, '1']); s.areas.forEach((a, i) => fields.push([`areaKey.${s.key}.${i}`, a.key], [`areaLabel.${s.key}.${i}`, a.label])); }
  r = await page('/admin/sections', [...fields, ['new.features', 'Mission']]);
  const data = JSON.parse(row().data);
  check('saving Sections keeps the unknown definition, and a new category avoids its address', r.status === 200 && data.sections[0].blurb === 'A changed description.' && J(data.sections.find((s) => s.key === 'mission')) === J(MISSION_DEF) && data.sections.find((s) => s.key === 'features').areas?.[0]?.key === 'mission-2', `${r.status} ${row().data.slice(0, 500)}`);
  const blocks = () => JSON.parse(one('SELECT blocks FROM homepage_layout WHERE id=1').blocks);
  r = await page('/admin/homepage', [['version', '1'], ['action', 'save'], ['design', 'classic'], ['key.0', 'intro'], ['visible.0', '1'], ['key.1', 'featured'], ['key.2', 'hero'], ['visible.2', '1']]);
  check('saving the home page keeps the unknown rail', blocks().some((b) => b.key === 'rail-aaaaaaaa' && b.section === 'mission') && blocks().find((b) => b.key === 'featured').visible === false, `${r.status} ${J(blocks())}`);
  r = await page('/admin/navigation', [['version', '1'], ['action', 'save'], ['id.0', 'home'], ['label.0', 'Start'], ['href.0', '/'], ['visible.0', '1'], ['order.0', '1'], ['id.1', 'mine'], ['label.1', 'Mission'], ['href.1', '/mission/'], ['visible.1', '1'], ['order.1', '2']]);
  check('saving the menu keeps its link to the unknown section', one('SELECT items FROM site_navigation WHERE id=1').items.includes('/mission/'), `${r.status}`);
  const held = (id) => db.prepare('SELECT section FROM user_sections WHERE user_id=? ORDER BY section').all(id).map((x) => x.section);
  r = await page('/admin/editors', [['action', 'role'], ['id', String(sessions.section.id)], ['role', 'section'], ['sections', 'youth']]);
  check('changing a section editor’s sections keeps the unknown assignment', J(held(sessions.section.id)) === J(['mission', 'youth']), `${r.status} ${J(held(sessions.section.id))}`);
  const audits = () => db.prepare("SELECT action, detail FROM audit_log WHERE action IN ('admin.sections_changed','admin.role_changed') ORDER BY id").all().map((a) => ({ action: a.action, ...JSON.parse(a.detail) }));
  check('the audit entry names the assignment that was kept', J(audits().at(-1)?.unknownKept) === J(['mission']), J(audits()));
  r = await page('/admin/editors', [['action', 'role'], ['id', String(sessions.only.id)], ['role', 'contributor']]);
  check('taking the role away removes every assignment, and the audit entry says so', held(sessions.only.id).length === 0 && J(audits().at(-1)?.unknownRemoved) === J(['mission']), `${r.status} ${J(held(sessions.only.id))} ${J(audits().at(-1))}`);

  /* ---------- clients ---------- */
  const text = 'A made-up body that is long enough to be accepted by the agent interface, twice over.';
  r = await api('/api/agent/stories', { title: 'Sample agent item', body: text, section: 'mission', sourceUrl: 'https://example.org/a' }, AGENT);
  check('the agent cannot create in an unknown section', r.status === 400 && r.data.error === 'bad_section', J(r));
  r = await api('/api/agent/stories', { title: 'Sample agent item', body: text, section: 'news', area: 'camp', additionalSections: ['mission'], sourceUrl: 'https://example.org/a' }, AGENT);
  check('nor add an unknown additional section', r.status === 400 && r.data.error === 'bad_additional_sections', J(r));
  r = await api('/api/agent/stories', { title: 'Sample agent item', body: text, section: 'news', area: 'camp', sourceUrl: 'https://example.org/a' }, AGENT);
  const agentId = r.data.id;
  db.prepare("UPDATE drafts SET section='mission', area='', additional_sections='[\"outreach\"]' WHERE id=?").run(agentId);
  r = await api('/api/agent/stories', { title: 'Sample agent item, again', body: text, additionalSections: [], sourceUrl: 'https://example.org/a' }, AGENT);
  check('an agent update that omits the section keeps the unknown keys, [] included', r.data.status === 'updated' && draftRow(agentId).section === 'mission' && draftRow(agentId).extra === J(['outreach']) && draftRow(agentId).title === 'Sample agent item, again', `${J(r)} ${J(draftRow(agentId))}`);
  const read = await api(`/api/agent/stories/${agentId}`, null, AGENT);
  check('the agent’s read-back works and holds nothing it could not send back as an extra', read.status === 200 && J(read.data.draft?.additionalSections) === '[]' && read.data.draft.section === 'mission', J(read).slice(0, 300));
  db.prepare("DELETE FROM drafts WHERE slug='sample-mission'").run();
  r = await api('/api/agent/stories/reopen', { slug: 'sample-mission', requestId: 'unknown-reopen-0001', changes: { area: 'camp' } }, AGENT);
  check('the agent cannot file a category under an unknown section', r.status === 400 && r.data.error === 'bad_area', J(r));
  r = await api('/api/agent/stories/reopen', { slug: 'sample-mission', requestId: 'unknown-reopen-0002', changes: { title: 'Reopened by the agent', additionalSections: ['youth'] } }, AGENT);
  const reopened = listed(one("SELECT * FROM drafts WHERE slug='sample-mission'"));
  check('the agent can reopen it; section and category stay', r.status === 201 && reopened?.section === 'mission' && reopened?.area === 'abroad' && reopened?.extra === J(['youth']), `${J(r)} ${J(reopened)}`);
  r = await api('/api/agent/sections', null, AGENT);
  check('the agent’s section list holds only known sections', r.status === 200 && !J(r.data).includes('"mission"'), J(r).slice(0, 300));
  const studio = (stories) => api('/api/publish', { newsletter: { name: 'Sample', issueDate: day(3) }, stories }, STUDIO);
  r = await studio([{ ref: 'a', title: 'Studio sample', author: 'Synthetic Author', section: 'mission', body: 'A made-up studio body.' }]);
  check('Studio cannot publish into an unknown section', r.status === 400, J(r));
  r = await studio([{ ref: 'a', title: 'Studio sample', author: 'Synthetic Author', section: 'features', body: 'A made-up studio body.' }]);
  const slug = r.data.stories?.[0]?.slug;
  db.prepare("UPDATE stories SET additional_sections='[\"mission\"]', rev=rev+1 WHERE slug=?").run(slug);
  db.prepare("UPDATE drafts SET additional_sections='[\"mission\"]' WHERE slug=?").run(slug);
  r = await studio([{ ref: 'a', title: 'Studio sample', author: 'Synthetic Author', section: 'features', body: 'A made-up studio body, sent again.', additionalSections: ['kids'] }]);
  check('a Studio republish keeps the unknown additional section', r.status === 200 && storyRow(slug)?.extra === J(['kids', 'mission']), `${J(r)} ${J(storyRow(slug))}`);

  /* ---------- the editor in a browser: its script rearranges the category menu ---------- */
  if (!process.env.PLAYWRIGHT_ROOT) skip('the browser checks, because PLAYWRIGHT_ROOT is not set');
  else if (findPlaywright()) {
    const { chromium } = createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json'))('playwright');
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
    db.prepare("UPDATE drafts SET section='mission', area='abroad', review_state='draft' WHERE id=?").run(ids.mission);
    const shots = process.env.SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
    const axe = [];
    for (const width of [390, 1280]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
      await context.setExtraHTTPHeaders({ Cookie: `__Host-imc_session=${sessions.admin.token}` });
      const tab = await context.newPage(); const errors = [];
      tab.on('pageerror', (e) => errors.push(e.message));
      await tab.goto(`${BASE}/admin/drafts/${ids.mission}`, { waitUntil: 'networkidle' });
      await tab.locator('#ed-tab-settings, [data-ed-tab="settings"], [aria-controls*="settings"]').first().click().catch(() => {});
      check(`${width}px: the editor opens with the unknown section and its category selected`, await tab.locator('#f-section').inputValue() === 'mission' && await tab.locator('#f-area').inputValue() === 'abroad', `${await tab.locator('#f-section').inputValue()} ${await tab.locator('#f-area').inputValue()}`);
      const saved = tab.waitForResponse((res) => res.url().endsWith(`/drafts/${ids.mission}/save`), { timeout: 30000 });
      await tab.locator('input[name=title]').fill(`Typed in a browser at ${width}`);
      await (await saved).finished();
      check(`${width}px: typing autosaves and keeps both`, draftRow(ids.mission).title === `Typed in a browser at ${width}` && draftRow(ids.mission).section === 'mission' && draftRow(ids.mission).area === 'abroad', J(draftRow(ids.mission)));
      if (shots) await tab.screenshot({ path: path.join(shots, `editor-unknown-${width}.png`) });
      if (process.env.AXE_JS) { await tab.addScriptTag({ path: process.env.AXE_JS }); axe.push(...await tab.evaluate(async () => (await window.axe.run(document.getElementById('f-section').closest('details'))).violations.map((v) => v.id))); }
      if (width === 1280) {
        const moved = tab.waitForResponse((res) => res.url().endsWith(`/drafts/${ids.mission}/save`), { timeout: 30000 });
        await tab.locator('#f-section').selectOption('features');
        await (await moved).finished();
        check('choosing a known section moves the draft', draftRow(ids.mission).section === 'features' && draftRow(ids.mission).area === '', J(draftRow(ids.mission)));
      }
      await tab.goto(`${BASE}/stories/sample-mission/`, { waitUntil: 'networkidle' });
      if (shots) await tab.screenshot({ path: path.join(shots, `story-unknown-${width}.png`) });
      if (process.env.AXE_JS) { await tab.addScriptTag({ path: process.env.AXE_JS }); axe.push(...await tab.evaluate(async () => (await window.axe.run(document.querySelector('main'))).violations.map((v) => v.id))); }
      check(`${width}px: no script errors`, !errors.length, errors.join('; '));
      await context.close();
    }
    // A key that is also the name of something every JavaScript object has.
    db.prepare("UPDATE stories SET section='constructor', area='', rev=rev+1 WHERE slug='sample-second'").run();
    const context = await browser.newContext(); const tab = await context.newPage();
    await tab.goto(`${BASE}/search/?q=sample`, { waitUntil: 'networkidle' });
    await tab.waitForFunction(() => document.body.textContent.includes('Title sample-second'), null, { timeout: 30000 });
    const metas = await tab.evaluate(() => [...document.querySelectorAll('li, article')].filter((e) => /Title sample-(second|mission)/.test(e.textContent)).map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
    check('search results name an unknown section “Stories”', metas.length >= 2 && metas.every((m) => m.includes('Stories ·') && !/function|undefined|mission ·|constructor ·/.test(m)), J(metas));
    await context.close();
    check('a story under such a key has its page', complete(await get('/stories/sample-second/')));
    if (process.env.AXE_JS) check('axe finds nothing in the changed parts', !axe.length, axe.join(', ')); else skip('axe, because AXE_JS is not set');
    await browser.close();
  }

  check('nothing was logged as a failure', !bad().length, bad().join('\n     '));
  await stop(server); db.close();

  /* ===================== only known keys: nothing changes ===================== */
  const base = baseBuild();
  if (!base.root) skip(`the identity check, because ${base.why}`);
  else {
    const A = path.join(scratch, 'known'), B = path.join(scratch, 'known-old');
    const known = seed(A, false); db.close(); fs.cpSync(A, B, { recursive: true }); db = openDatabase(A);
    server = start(SERVE, 0, A, 'new'); const old = start(base.root, 1, B, 'base');
    check('both builds start on the same data', await server.ready && await old.ready);
    /** The new editor (issue #221) is later than the older build: leave out its own markup, and nothing else, before comparing. */
    /** Issue #223 tied these fields, which the new editor moves out of the form, to it by name. Others that have the attribute keep it. */
    const tied = (s) => s.replace(/<input\b[^>]*>/g, (tag) => (/ name="(title|dek|keyPointsPresent|keyPoint[0-2]|photo_\d+_(alt|caption|fit|fitFill|focalX|focalY|zoom)|photoLayout)"/.test(tag) ? tag.replace(' form="draft-form"', '') : tag))
      .replace(/ data-problem-kind(="[^"]*")?/g, '').replace(/ data-review-back(="[^"]*")?/g, '').replace(/ id="raw-html-warning"/g, '');
    const withoutCanvas = (s) => tied(s).replace(/<div class="cv-page" data-canvas-readonly=[^>]*><\/div>/g, '').replace(/<div class="cv-switch"[^>]*><button[^>]*>Try the new editor<\/button>\s*<\/div>/g, '')
      .replace(/<div class="cv" id="canvas-editor"[\s\S]*?<div class="cv-menu"[^>]*><\/div>\s*<\/div>/g, '').replace(/ data-classic-words(="[^"]*")?/g, '');
    // The build names the story page's stylesheet after what shares it, so #221 renamed the file; its rules are the same.
    const normal = (s) => withoutCanvas(withoutSearchDetails(s)).replace(/\/_astro\/([^"'?]+?)\.[\w-]{8}\.(js|css)/g, '/_astro/$1.$2').replaceAll('/_astro/StoryPage.css', '/_astro/story-view.css').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '<script></script>').replaceAll(OLD, BASE).replaceAll(`localhost:${PORT + 1}`, `localhost:${PORT}`).replace(/"generated": ?"[^"]+"/, '"generated":""').replace(/data-astro-cid-\w+(="true")?/g, '').replace(/name="page_user" value="\d+"/g, '').replace(/custom-[0-9a-f-]{36}/g, 'custom-id');
    const differ = [];
    const compare = (name, a, b) => { const x = normal(a.text), y = normal(b.text); if (a.status === b.status && x === y) return; let i = 0; while (i < x.length && x[i] === y[i]) i++; differ.push(`${name} (${a.status}/${b.status}): ${J(x.slice(i - 80, i + 60))} | ${J(y.slice(i - 80, i + 60))}`); };
    const SAME = [...PUBLIC, '/youth/', '/rss.xml', '/stories.json', '/api/navigation', '/api/search?q=sample'];
    for (const u of SAME) compare(u, await get(u, null, OLD), await get(u));
    // The Sections page gained "Add a section" in part 2; test-sections.mjs and test-section-lifecycle.mjs cover it.
    for (const u of [...ADMIN.filter((x) => !x.startsWith('/admin/drafts/') && x !== '/admin/sections'), ...['mission', 'shared', 'restore'].flatMap((k) => [`/admin/drafts/${known[k]}`, `/admin/drafts/${known[k]}/publish`])]) compare(u, await get(u, 'admin', OLD), await get(u, 'admin'));
    for (const u of ['/admin', '/admin/published', `/admin/drafts/${known.shared}`]) compare(`${u} (section editor)`, await get(u, 'section', OLD), await get(u, 'section'));
    for (const [name, url, token] of [['agent sections', '/api/agent/sections', AGENT], ['studio sections', '/api/publish', STUDIO], ['studio stories', '/api/stories?limit=100', STUDIO]]) {
      const h = { Authorization: `Bearer ${token}` };
      compare(name, await get(url, null, OLD, h), await get(url, null, BASE, h));
    }
    check(`with only known keys, ${SAME.length} public pages and feeds, the dashboard and the APIs are byte for byte the same (file name hashes and script bodies aside)`, !differ.length, differ.slice(0, 6).join('\n     '));
    await stop(server); await stop(old); db.close();
  }
} finally {
  for (const s of servers) await stop(s);
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${checks} checks passed${failed.length ? `, ${failed.length} FAILED:\n  ${failed.join('\n  ')}` : ''}${notes.length ? `; skipped: ${notes.join('; ')}` : ''}`);
if (failed.length) process.exit(1);
