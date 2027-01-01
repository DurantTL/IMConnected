// Issue #188, part 2: an administrator adds sections and retires them. A new section works at once everywhere; retiring
// one moves 2,000 stories and everything else in one go, keeps old addresses and old clients working, and gives nobody
// rights they did not have. With nothing added the site is unchanged, and rolling back to the releases before loses
// nothing. Real servers on throwaway DATA_DIRs, synthetic data only. Run `npm run build` first.
//   TOLERANT_REF  the release with part 1 (default 82df7ff, main when this was written): identity and clean rollback. OLD_REFS the releases before it
//                 (default "2e65bca 8485f74"). A reference not in this checkout SKIPS with a line saying so.
//   PORT (default 6430; uses +1, +2). Browser checks need PLAYWRIGHT_ROOT and CHROMIUM_PATH; AXE_JS; SHOTS=<dir>.
//   KEEP_GOING=1 reports every failure instead of stopping at the first.
import { withoutSearchDetails } from './without-search-details.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { readStored } from '../src/lib/sections.ts';
import { sectionInputs } from '../src/lib/section-settings.ts';
import { withoutEntranceScript } from './without-entrance-script.mjs';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd(), PORT = Number(process.env.PORT || 6430);
const at = (n) => `http://localhost:${PORT + n}`;
const BASE = at(0), OTHER = at(1), SECOND = at(2);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-lifecycle-'));
const DATA = path.join(scratch, 'data');
const AGENT = 'synthetic-agent-token-0123456789abcdef-lifecycle', STUDIO = 'synthetic-studio-token-0123456789abcdef-lifecycle';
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
const BODY = 'A made-up paragraph of this sample story, long enough to publish. '.repeat(5);

/* ===================== servers and requests ===================== */
function start(root, n, dataDir, label, extra = {}) {
  const server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: root, env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT + n), DATA_DIR: dataDir, SITE_URL: at(n), AUTH_SECRET: 'synthetic-lifecycle-auth-' + 's'.repeat(40), AGENT_API_TOKEN: AGENT, PUBLISH_TOKEN: STUDIO, SUBMIT_RATE_LIMIT: '1000', TRUST_PROXY: 'true', NODE_OPTIONS: `--require ${path.join(ROOT, 'scripts/test-dns-preload.cjs')}`, TURNSTILE_SECRET_KEY: '', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', SCHEDULE_CHECK_MS: '500', SCHEDULE_START_DELAY_MS: '0', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(`[${label}] ${d}`)); server.stderr.on('data', (d) => logs.push(`[${label}] ${d}`));
  servers.push(server);
  server.ready = (async () => {
    for (let i = 0; i < 100; i++) {
      try { await fetch(`${at(n)}/admin/login`); } catch { await delay(100); continue; }
      for (let j = 0; j < 300; j++) { if ((await (await fetch(`${at(n)}/api/search?q=sample`)).json().catch(() => ({}))).ok) break; await delay(100); }
      return true;
    }
    return false;
  })();
  return server;
}
const stop = async (s) => { if (s.exitCode !== null || s.signalCode !== null) return; const gone = new Promise((r) => s.once('exit', r)); s.kill(); await gone; };

const sessions = {};
const headers = (role, base) => (role ? { Cookie: `__Host-imc_session=${sessions[role].token}`, Origin: base } : {});
const get = async (url, role, base = BASE, extra = {}) => {
  const res = await fetch(base + url, { redirect: 'manual', headers: { ...headers(role, base), ...extra } });
  return { status: res.status, text: await res.text(), location: res.headers.get('location'), cache: res.headers.get('cache-control') };
};
const post = async (url, fields, role = 'admin', extra = {}, base = BASE) => { const res = await fetch(base + url, { method: 'POST', redirect: 'manual', headers: { ...headers(role, base), 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html', ...extra }, body: new URLSearchParams(fields) }); return { status: res.status, text: await res.text(), location: res.headers.get('location') }; };
const api = async (url, body, token, base = BASE) => { const res = await fetch(base + url, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: J(body) } : {}) }); return { status: res.status, data: await res.json().catch(() => ({})) }; };
const parsed = (r) => { try { return JSON.parse(r.text); } catch { return {}; } };
const one = (sql, ...v) => db.prepare(sql).get(...v);
const all = (sql, ...v) => db.prepare(sql).all(...v);
const run = (sql, ...v) => db.prepare(sql).run(...v);
const version = () => one('SELECT version FROM section_settings WHERE id=1')?.version ?? 0;
const storyRow = (slug) => one('SELECT section,area,additional_sections AS a,extra_sections AS x,status,title,updated_at,published_at,edited_at,rev FROM stories WHERE slug=?', slug);
const draftRow = (id) => one('SELECT section,area,additional_sections AS a,extra_sections AS x,updated_at,status,title,publish_at,review_state,review_version,slug FROM drafts WHERE id=?', id);
const errorOf = (r) => /class="admin-error[^"]*"[^>]*>([\s\S]*?)<\/p>/.exec(r.text)?.[1]?.replace(/<[^>]+>/g, '').trim() ?? '';
const complete = (r) => r.status === 200 && r.text.includes('</html>');

const addFields = (over = {}, action = 'confirm', role = 'admin') => {
  const v = { label: 'Mission', short: '', blurb: 'Made-up mission stories.', key: '', categories: '', submittable: true, areaRequired: false, ...over };
  return [['version', String(over.version ?? version())], ['page_user', String(sessions[role].id)], ['action', action], ['label', v.label], ['short', v.short], ['blurb', v.blurb], ['key', v.key], ['categories', v.categories], ...(v.submittable ? [['submittable', '1']] : []), ...(v.areaRequired ? [['areaRequired', '1']] : [])];
};
const add = (over, role = 'admin', base = BASE) => post('/admin/sections/new', addFields(over, 'confirm', role), role, {}, base);
const retireFields = (key, to, areas = {}, action = 'preview', fingerprint = '', v = version()) => [['key', key], ['to', to], ['page_user', String(sessions.admin.id)], ['version', String(v)], ['action', action], ['fingerprint', fingerprint], ...Object.entries(areas).map(([k, a]) => [`area.${k}`, a])];
const preview = async (key, to, areas = {}) => { const r = await post(`/admin/sections/retire?key=${key}`, retireFields(key, to, areas)); return { ...r, fingerprint: /name="fingerprint" value="([0-9a-f]{64})"/.exec(r.text)?.[1] }; };
const confirm = (key, to, areas, fingerprint, v) => post(`/admin/sections/retire?key=${key}`, retireFields(key, to, areas, 'confirm', fingerprint, v ?? version()));

function seed(dir) {
  db = openDatabase(dir); runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  run('INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?)', 'git_adopted_at', String(now), now);
  for (const [key, role, access, held] of [['admin', 'admin', 'full', []], ['editor', 'editor', 'full', []], ['section', 'editor', 'section', ['news']], ['only', 'editor', 'section', []]]) {
    const id = Number(run("INSERT INTO users(email,name,role,access,status,created_at,updated_at) VALUES(?,?,?,?,'active',?,?)", `${key}@synthetic.invalid`, `Synthetic ${key}`, role, access, now, now).lastInsertRowid);
    for (const s of held) run('INSERT INTO user_sections(user_id,section) VALUES(?,?)', id, s);
    const token = randomBytes(32).toString('base64url');
    run('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed,fresh_at) VALUES(?,?,?,?,?,1,?)', sha(token), id, now, now, now + 3 * 3600000, now);
    sessions[key] = { id, token };
  }
  run("INSERT INTO newsletter_issues(number,date,title,created_at,updated_at) VALUES(1,?,'A sample issue',?,?)", day(3), now, now);
  story('sample-news', 'news', 'camp', [], 1); story('sample-feature', 'features', '', [], 2); story('sample-youth', 'youth', 'youth', [], 3);
}
// Issue #282 part two changed this screen on purpose: more designs, "Add a part", the signed-in person in the form and a
// larger stylesheet. Exactly those are set aside; the block rows and buttons must still read the same.
const homeScreen = (s) => s.replace(/<link rel="stylesheet" href="\/_astro\/homepage[^"]*"\s*\/?>/g, '')
  .replace(/<fieldset class="homepage-designs"[\s\S]*?<\/fieldset>/, '').replace(/<details class="homepage-parts"[\s\S]*?<\/details>/, '')
  .replace(/(name="version" value="\d+"\s*\/?>\s*)<input type="hidden" name="page_user" value="\d+"\s*\/?>/, '$1')
  // The unseen first button (Enter saves nothing), the two messages the script shows, and Save layout repeated at the end.
  .replace(/<button class="layout-default"[\s\S]*?<\/button>\s*<p class="homepage-unsaved" role="status" data-typed[\s\S]*?<\/p>\s*<div class="admin-error" role="alert" data-send-lost[\s\S]*?<\/div>/, '')
  .replace(/<div class="homepage-actions homepage-actions-end"[\s\S]*?<\/div>/, '');

// Issue #282 part one rebuilt the Appearance screen around fonts and styles: what must still read the same is the color
// theme and accent choices, and which of them is selected.
const themeChoices = (s) => JSON.stringify([...s.matchAll(/<input[^>]*name="(?:theme|section_accents|version)"[^>]*>/g)].map((m) => ['name', 'value', 'checked'].map((a) => new RegExp(`\\s${a}(?:="([^"]*)")?(?=[\\s/>])`).exec(m[0])?.slice(0, 2).join(':') ?? '').join('|').replace(/\s/g, '')));

/** A story as this release stores it: the original sections in one column, added ones in the other. */
const ORIGINAL = ['news', 'features', 'youth', 'kids'];
function story(slug, section, area, extra = [], n = 1, title = `Title ${slug}`) {
  return Number(run(`INSERT INTO stories(slug,title,dek,section,area,author,church,date,body,featured,draft,status,source,published_at,updated_at,additional_sections,extra_sections,newsletter_issue)
    VALUES(?,?,'A made-up summary.',?,?,'Synthetic Author','Synthetic Church',?,?,0,0,'live','editor',?,?,?,?,1)`, slug, title, section, area, day(n % 900), BODY, now - n * 60000, now - n * 60000, J(extra.filter((k) => ORIGINAL.includes(k))), J(extra.filter((k) => !ORIGINAL.includes(k)))).lastInsertRowid);
}
function draft(title, section, area, extra = [], more = {}) {
  return Number(run("INSERT INTO drafts(status,source,title,section,area,author,church,date,body,additional_sections,extra_sections,created_at,updated_at,created_by,updated_by) VALUES(?,'editor',?,?,?,'Synthetic Author','Synthetic Church',?,?,?,?,?,?,?,?)",
    more.status ?? 'in_review', title, section, area, day(1), BODY, J(extra.filter((k) => ORIGINAL.includes(k))), J(extra.filter((k) => !ORIGINAL.includes(k))), now, now, sessions.admin.id, sessions.admin.id).lastInsertRowid);
}
const editorForm = (id, change = {}) => {
  const r = draftRow(id);
  return [['version', String(change.version ?? r.updated_at)], ['title', change.title ?? r.title], ['section', change.section ?? r.section], ['area', change.area ?? r.area], ['author', 'Synthetic Author'], ['date', day(1)], ['body', BODY], ['additionalSectionsPresent', '1'], ...(change.extra ?? []).map((k) => ['additionalSections', k])];
};
const save = (id, change, role = 'admin') => post(`/api/admin/drafts/${id}/save`, editorForm(id, change), role, { Accept: 'application/json' });
const bad = () => [...new Set(logs.join('').split('\n').filter((l) => /TypeError|\[ERROR\]|could not read|Additional sections must|uncaught|SQLite error/i.test(l)).map((l) => l.trim().slice(0, 200)))];

const modules = () => { let m = ROOT; while (!fs.existsSync(path.join(m, 'node_modules/astro')) && path.dirname(m) !== m) m = path.dirname(m); return path.join(m, 'node_modules'); };
const built = new Map();
/** An earlier release, built, or null when the reference is not here. */
function release(ref) {
  if (built.has(ref)) return built.get(ref);
  const dir = path.join(scratch, `release-${ref}`); fs.mkdirSync(dir);
  try { execFileSync('sh', ['-c', 'git archive "$1" -o "$2/r.tar" && tar -x -f "$2/r.tar" -C "$2"', 'sh', ref, dir], { cwd: ROOT, stdio: 'ignore' }); } catch { built.set(ref, null); return null; }
  fs.symlinkSync(modules(), path.join(dir, 'node_modules'));
  execFileSync(process.execPath, [path.join(modules(), 'astro/bin/astro.mjs'), 'build'], { cwd: dir, stdio: 'ignore' });
  built.set(ref, dir); return dir;
}
const PUBLIC = ['/', '/news/', '/news/camp/', '/features/', '/youth/', '/kids/', '/stories/sample-news/', '/announcements/', '/issues/', '/issues/1/', '/submit/', '/search/', '/rss.xml', '/stories.json', '/api/navigation', '/api/search?q=sample'];

try {
  /* ===================== nothing added: nothing changes ===================== */
  const TOLERANT = process.env.TOLERANT_REF || '82df7ff';
  {
    const A = path.join(scratch, 'same'), B = path.join(scratch, 'same-old');
    seed(A); db.close(); fs.cpSync(A, B, { recursive: true });
    const before = release(TOLERANT);
    if (!before) skip(`the identity check, because ${TOLERANT} is not in this checkout`);
    else {
      const a = start(ROOT, 0, A, 'new'), b = start(before, 1, B, 'before');
      check('both releases start on the same data', await a.ready && await b.ready);
      // #221 renamed the story page's stylesheet (the build names it after what shares it); its rules are the same.
      // Issue #247 added one menu link, Connections, and #245 renamed Editors to People and added Roles (its own screen, redesigned
      // there, is left out below); nothing else may differ.
      // Issue #250 added one form to the dashboard's menu, "Try the new dashboard"; only exactly that may differ.
      // Issue #255 added the menu link Organization.
      // Issue #296 added the menu link Features, #304 Publishing rules, #258 Media storage.
      // Issue #260 added the menu link Style guide and `styleGuide` in the agent's section list.
      const normal = (s) => withoutEntranceScript(withoutSearchDetails(s)).replace(/<li><a href="\/admin\/site-check" title="Site check"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/g, '').replace(/<li><a href="\/admin\/redirects" title="Old links"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace(/<li><a href="\/admin\/search" title="Reader search"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace(/<li><a href="\/admin\/google" title="Google and sharing"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace(/<li><a href="\/admin\/storage" title="Media storage"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace(/<li><a href="\/admin\/publishing-rules" title="Publishing rules"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace(/<li><a href="\/admin\/features" title="Features"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace(/"styleGuide":\{[^{}]*\},?/, '').replace(/<li><a href="\/admin\/style-guide" title="Style guide"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace(/<li><a href="\/admin\/organization" title="Organization"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace(/<form method="post" action="\/api\/admin\/dashboard"><input type="hidden" name="page_user" value="\d+"><input type="hidden" name="to" value="new"><button type="submit" title="Try the new dashboard"><span class="adm-label">Try the new dashboard<\/span><\/button><\/form>/g, '').replace(/<li><a href="\/admin\/(editors|roles)" title="[^"]*"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/g, '').replace(/<li><a href="\/admin\/services" title="Connections"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace(/<li><a href="\/admin\/notices" title="Email notices"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace(/<li><a href="\/admin\/security" title="Sign-in and security"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/, '').replace(/\/_astro\/([^"'?]+?)\.[\w-]{8}\.(js|css)/g, '/_astro/$1.$2').replaceAll('/_astro/StoryPage.css', '/_astro/story-view.css').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '<script></script>').replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '').replaceAll(OTHER, BASE).replaceAll(`localhost:${PORT + 1}`, `localhost:${PORT}`).replace(/"generated": ?"[^"]+"/, '"generated":""').replace(/data-astro-cid-\w+(="true")?/g, '');
      const differ = [];
      const compare = (name, x, y) => { const view = name === '/admin/homepage' ? (t) => homeScreen(normal(t)) : name === '/admin/appearance' ? themeChoices : normal; const p = view(x.text), q = view(y.text); if (x.status === y.status && p === q) return; let i = 0; while (i < p.length && p[i] === q[i]) i++; differ.push(`${name} (${x.status}/${y.status}) ${J(p.slice(i - 80, i + 60))} | ${J(q.slice(i - 80, i + 60))}`); };
      for (const u of PUBLIC) compare(u, await get(u, null, OTHER), await get(u));
      for (const u of ['/admin', '/admin/published', '/admin/calendar', '/admin/homepage', '/admin/appearance']) compare(u, await get(u, 'admin', OTHER), await get(u, 'admin'));
      for (const [name, url, token] of [['agent sections', '/api/agent/sections', AGENT], ['studio sections', '/api/publish', STUDIO], ['studio stories', '/api/stories?limit=100', STUDIO]]) {
        const h = { Authorization: `Bearer ${token}` };
        compare(name, await get(url, null, OTHER, h), await get(url, null, BASE, h));
      }
      check(`with nothing added, ${PUBLIC.length} public pages and feeds, the dashboard lists and the APIs are unchanged`, !differ.length, differ.slice(0, 5).join('\n     '));
      await stop(a); await stop(b);
    }
  }

  /* ===================== adding ===================== */
  seed(DATA);
  const publishHold = path.join(scratch, 'publish-hold');
  let server = start(ROOT, 0, DATA, 'new', { STORY_SYNC_TEST: '1', PUBLISH_TEST_HOLD_FILE: publishHold }); check('the server starts', await server.ready);
  await get('/'); await get('/news/'); // cached before anything is added
  check('the new pages are for administrators only', (await get('/admin/sections/new', 'editor')).status === 403 && (await get('/admin/sections/retire?key=news', 'section')).status === 403 && (await add({}, 'editor')).status === 403 && !one('SELECT 1 FROM added_sections'));
  check('a form sent under another person’s page is refused', (await post('/admin/sections/new', addFields().map(([k, v]) => [k, k === 'page_user' ? '999' : v]))).status === 409 && !one('SELECT 1 FROM added_sections'));
  check('a cross-site post is refused', (await post('/admin/sections/new', addFields(), 'admin', { Origin: 'https://elsewhere.example' })).status === 403);
  const taken = ['admin', 'api', 'stories', 'submit', 'search', 'pages', 'topics', 'series', 'authors', 'churches', 'issues', 'announcements', 'columns', 'news', 'kids', 'camp', 'page', 'constructor', 'sample-news', 'rss', 'media', 'images', 'A B', 'x', 'trailing-', '../x', 'UPPER'];
  const accepted = [];
  for (const key of taken) { const r = await post('/admin/sections/new', addFields({ key }, 'review')); if (r.status !== 400 || !errorOf(r)) accepted.push(`${key} ${r.status}`); }
  check(`${taken.length} addresses that are routes, reserved, in use or badly formed are refused`, !accepted.length, accepted.join(', '));
  {
    const routes = [...fs.readdirSync(path.join(ROOT, 'src/pages')), ...fs.readdirSync(path.join(ROOT, 'public'))].map((f) => f.replace(/\.(astro|ts)$/, '')).filter((f) => !f.startsWith('[') && f !== 'index' && !f.includes('.'));
    const free = [];
    for (const key of routes) { const r = await post('/admin/sections/new', addFields({ key }, 'review')); if (r.status !== 400) free.push(key); }
    check(`every top-level route and public folder (${routes.length}) is refused`, routes.length > 10 && !free.length, free.join(', '));
  }
  let r = await post('/admin/sections/new', addFields({ label: 'World Mission', categories: 'Abroad\nAt home' }, 'review'));
  check('the first step shows what will be made, with a suggested address that can be changed, and saves nothing', r.status === 200 && /name="key" value="world-mission"/.test(r.text) && r.text.includes('Categories: Abroad, At home') && !one('SELECT 1 FROM added_sections') && version() === 0, errorOf(r));
  check('a second section cannot take the same name', errorOf(await post('/admin/sections/new', addFields({ label: 'News' }, 'review'))).includes('used twice'));

  // Two processes, one version: the second to save is told, and only one section exists.
  const hold = path.join(scratch, 'hold');
  const second = start(ROOT, 2, DATA, 'second', { STORY_SYNC_TEST: '1', SECTIONS_TEST_SAVE_HOLD: hold });
  check('a second server process starts', await second.ready);
  fs.writeFileSync(hold, '');
  const slow = add({ label: 'Slow section', version: 0 }, 'admin', SECOND);
  await delay(800);
  r = await add({ label: 'World Mission', key: 'mission', categories: 'Abroad\nAt home', version: 0 });
  fs.rmSync(hold);
  const lost = await slow;
  check('when two processes save at once, one wins and the other is told', r.status === 303 && lost.status === 409 && all('SELECT key FROM added_sections').map((x) => x.key).join() === 'mission' && version() === 1, `${r.status} ${lost.status} ${errorOf(lost)}`);
  check('after saving, the address returns to Sections with focus on the message', r.location === '/admin/sections?added=mission' && (await get(r.location, 'admin')).text.includes('World Mission was added at /mission/'));
  await stop(second);

  /* ---------- it works at once, without a restart ---------- */
  r = await get('/mission/');
  check('its page is there at once and is friendly when empty', r.status === 200 && r.text.includes('No stories here yet.') && r.text.includes('Made-up mission stories.'), r.status);
  check('its category pages are there too', (await get('/mission/abroad/')).status === 200 && (await get('/mission/nowhere/')).status === 404);
  r = await get('/');
  check('an empty section is not offered in the home page’s directory, but is in the footer and default menu', !/topic-directory[\s\S]*href="\/mission\/"[\s\S]*<\/nav>/.test(r.text.slice(r.text.indexOf('topic-directory'), r.text.indexOf('</nav>', r.text.indexOf('topic-directory')) + 6)) && r.text.includes('href="/mission/"'));
  const nav = parsed(await get('/api/navigation'));
  check('the public menu data names it', nav.sections?.some((s) => s.key === 'mission' && s.submittable) && nav.items?.some((i) => i.href === '/mission/'), J(nav).slice(0, 300));
  check('the agent’s and Studio’s lists name it', (await api('/api/agent/sections', null, AGENT)).data.sections?.some((s) => s.key === 'mission') && (await api('/api/publish', null, STUDIO)).data.sections?.some((s) => s.key === 'mission'));
  check('the editor, the section-editor boxes, the home page rails and the published list offer it', (await get('/admin/editors', 'admin')).text.includes('value="mission"') && (await get('/admin/published', 'admin')).text.includes('value="mission"') && (await get(`/admin/drafts/${draft('Sample offer draft', 'news', 'camp')}`, 'admin')).text.includes('value="mission"'));
  const submit = new FormData();
  for (const [k, v] of Object.entries({ name: 'Riley Sample', church: 'Example Hills Church', email: 'riley.sample@e2e-mail.com', title: 'Sample mission submission', body: 'A made-up sentence for the form. '.repeat(9), consent: 'yes', section: 'mission' })) submit.set(k, v);
  const sent = await fetch(`${BASE}/api/submit`, { method: 'POST', headers: { Accept: 'application/json', Origin: BASE }, body: submit });
  check('the public can submit to it', sent.status === 200 && one("SELECT section FROM drafts WHERE title='Sample mission submission'")?.section === 'mission', sent.status);
  r = await api('/api/agent/stories', { title: 'Sample agent mission', body: BODY, section: 'mission', area: 'abroad', additionalSections: ['youth'], sourceUrl: 'https://example.org/m' }, AGENT);
  const agentId = r.data.id;
  check('the agent can create in it', r.status === 201 && draftRow(agentId).section === 'mission', J(r));
  r = await api('/api/publish', { newsletter: { name: 'Sample', issueDate: day(3) }, stories: [{ ref: 'a', title: 'Studio mission sample', author: 'Synthetic Author', section: 'news', area: 'camp', additionalSections: ['mission', 'youth'], body: 'A made-up studio body.' }] }, STUDIO);
  const studioSlug = r.data.stories?.[0]?.slug;
  check('Studio can publish into it; only the original sections go in the old column', r.status === 200 && storyRow(studioSlug).a === '["youth"]' && storyRow(studioSlug).x === '["mission"]', J(r) + J(studioSlug && storyRow(studioSlug)));
  check('it appears there, in search, in the feeds and in its home page rail', (await get('/mission/')).text.includes('Studio mission sample') && parsed(await get('/api/search?q=studio&section=mission')).results?.length === 1 && parsed(await get('/stories.json')).stories?.some((s) => s.additionalSections?.includes('mission')) && (await get('/rss.xml')).text.includes('<category>World Mission</category>'));
  story('sample-rail', 'news', 'camp', ['mission'], 50, 'Sample older mission story'); // the newest ones are in the top block, which rails skip
  r = await post('/admin/homepage', [['version', '0'], ['action', 'save'], ['design', 'classic'], ['key.0', 'intro'], ['visible.0', '1'], ['key.1', 'hero'], ['visible.1', '1'], ['key.2', 'topics'], ['visible.2', '1'], ['key.3', 'rail-bbbbbbbb'], ['visible.3', '1'], ['section.3', 'mission']]);
  check('a home page rail can be added for it, and its directory entry appears once it has a story', (await get('/')).text.includes('>World Mission</h2>') && /href="\/mission\/" data-sec="mission"/.test((await get('/')).text), errorOf(r));
  r = await post('/admin/editors', [['action', 'role'], ['id', String(sessions.only.id)], ['role', 'section'], ['sections', 'mission']]);
  check('a section editor can be given it, and then holds it', all('SELECT section FROM user_sections WHERE user_id=?', sessions.only.id).map((x) => x.section).join() === 'mission' && (await get(`/admin/drafts/${agentId}`, 'only')).status === 200, `${r.status} ${errorOf(r)}`);
  check('the drafts and published lists filter by it', (await get('/admin?section=mission', 'admin')).text.includes('Sample agent mission') && !(await get('/admin?section=mission', 'admin')).text.includes('Sample offer draft') && (await get('/admin/published?section=mission', 'admin')).text.includes('Studio mission sample'));
  r = await post('/admin/sections', (() => { const f = [['version', String(version())], ['page_user', String(sessions.admin.id)], ['action', 'confirm']]; return f; })());
  check('saving Sections with a form that lacks a section is refused', r.status === 400);

  // An added section is edited like the others: renamed, given a category, moved; no story or draft row is written.
  {
    const current = () => sectionInputs(readStored(one('SELECT data FROM section_settings WHERE id=1')?.data ?? '', all('SELECT * FROM added_sections')).list);
    const send = (list) => {
      const f = [['version', String(version())], ['page_user', String(sessions.admin.id)], ['action', 'confirm']];
      for (const s of list) { f.push(['section', s.key], [`label.${s.key}`, s.label], [`short.${s.key}`, s.short], [`blurb.${s.key}`, s.blurb]); if (s.submittable) f.push([`submittable.${s.key}`, '1']); s.areas.forEach((a, i) => { f.push([`areaKey.${s.key}.${i}`, a.key], [`areaLabel.${s.key}.${i}`, a.label]); if (a.hidden) f.push([`areaHidden.${s.key}.${i}`, '1']); }); }
      return post('/admin/sections', f);
    };
    const rows = J(all('SELECT id,rev,updated_at FROM stories ORDER BY id')) + J(all('SELECT id,updated_at FROM drafts ORDER BY id'));
    const list = current(), i = list.findIndex((s) => s.key === 'mission');
    Object.assign(list[i], { label: 'World Missions', blurb: 'Changed description.' });
    list[i].areas.push({ key: '', label: 'Far away', hidden: false });
    [list[i - 1], list[i]] = [list[i], list[i - 1]];
    r = await send(list);
    const after = current().map((s) => s.key);
    check('an added section can be renamed, given a category and moved', r.status === 200 && after.indexOf('mission') === i - 1 && (await get('/mission/far-away/')).status === 200 && (await get('/mission/')).text.includes('Changed description.') && parsed(await get('/api/navigation')).sections.map((s) => s.key).join() === after.join(), `${r.status} ${errorOf(r)} ${after.join()}`);
    check('saving it rewrites no story or draft', J(all('SELECT id,rev,updated_at FROM stories ORDER BY id')) + J(all('SELECT id,updated_at FROM drafts ORDER BY id')) === rows);
  }

  // Twelve at most.
  for (let i = 2; i <= 8; i++) assert.equal((await add({ label: `Extra number ${i}`, key: `extra-${i}` })).status, 303, `adding ${i}`);
  r = await add({ label: 'Thirteenth', key: 'thirteenth' });
  check('there can be at most 12 sections', all('SELECT 1 FROM added_sections').length === 8 && r.status === 400 && errorOf(r).includes('at most 12') && (await get('/admin/sections', 'admin')).text.includes('most there can be'), errorOf(r));
  r = await post('/admin/navigation', [['version', '0'], ['action', 'reset']]);
  const storedMenu = () => JSON.parse(one('SELECT items FROM site_navigation WHERE id=1')?.items ?? 'null');
  check('restoring the default menu with 12 sections stores twelve links and says which sections were left out', storedMenu()?.length === 12 && r.status === 200 && /these sections were left out: Extra number 6, Extra number 7, Extra number 8\./.test(r.text) && parsed(await get('/api/navigation')).items?.length === 12, `${r.status} ${storedMenu()?.length} ${/role="status">([^<]*)/.exec(r.text)?.[1]}`);
  run('DELETE FROM site_navigation');
  await add({ label: 'x', key: '!' }); // refused; nothing changes
  r = await get('/admin/navigation', 'admin');
  check('a menu never saved is listed as what fits, with the rest named; the public menu still shows every section', (r.text.match(/name="label\.\d+"/g) ?? []).length === 12 && /id="menu-left-out"[^>]*>[^<]*Extra number 6, Extra number 7, Extra number 8/.test(r.text.replace(/<!--[^>]*-->/g, '')), /id="menu-left-out"[\s\S]{0,200}/.exec(r.text)?.[0]);
  const menuFields = (items, version) => [['version', String(version)], ['action', 'save'], ...items.flatMap((it, i) => [[`id.${i}`, it.id], [`label.${i}`, it.label], [`href.${i}`, it.href], [`order.${i}`, String(i + 1)], [`visible.${i}`, 'on']])];
  const links = (n) => Array.from({ length: n }, (_, i) => ({ id: `link-${i}`, label: `Link ${i}`, href: `/pages/sample-${i}/` }));
  r = await post('/admin/navigation', menuFields(links(13), 0));
  check('thirteen links are refused in plain words and nothing is stored', r.status === 400 && errorOf(r).includes('can hold 12 links and this has 13') && !one('SELECT 1 FROM site_navigation'), `${r.status} ${errorOf(r)}`);
  // M4: a longer stored menu (however it got there) is shown whole and is never cut without saying so.
  run('INSERT INTO site_navigation(id,version,items,updated_at) VALUES(1,1,?,?)', J(links(13).map((l) => ({ ...l, visible: true }))), now);
  r = await get('/admin/navigation', 'admin');
  check('every saved link has a row, also beyond twelve', r.status === 200 && r.text.includes('name="label.12"') && r.text.includes('value="Link 12"'), r.status);
  r = await post('/admin/navigation', menuFields(links(13), 1));
  check('saving them all back is refused, not silently shortened', r.status === 400 && storedMenu().length === 13, `${r.status} ${storedMenu().length}`);
  r = await post('/admin/navigation', menuFields(links(13).slice(1), 1));
  check('and it saves once one is removed', r.status === 200 && storedMenu().length === 12 && storedMenu().at(-1).label === 'Link 12', `${r.status} ${errorOf(r)}`);
  run('DELETE FROM site_navigation');
  for (let i = 3; i <= 8; i++) { const p = await preview(`extra-${i}`, 'news', { '': 'conference' }); assert.equal((await confirm(`extra-${i}`, 'news', { '': 'conference' }, p.fingerprint)).status, 303, `retiring extra-${i}: ${errorOf(p)}`); }

  // A retired section leaves the later ones' stored places past the end of the list: the next one added still goes last.
  check('a section added after a retirement goes last, and the message names it', await (async () => {
    const out = async (key) => { const p = await preview(key, 'news', { '': 'camp' }); return (await confirm(key, 'news', { '': 'camp' }, p.fingerprint)).status === 303; };
    await add({ label: 'Zebra', key: 'zebra' }); await add({ label: 'Yak', key: 'yak' }); await out('zebra');
    const made = await add({ label: 'Aardvark', key: 'aardvark' });
    const keys = parsed(await get('/api/navigation')).sections.map((s) => s.key);
    await out('yak'); await out('aardvark');
    return made.location === '/admin/sections?added=aardvark' && keys.at(-1) === 'aardvark' && keys.at(-2) === 'yak';
  })());

  /* ===================== retiring a section with 2,000 stories ===================== */
  db.exec('BEGIN');
  for (let i = 0; i < 2000; i++) story(`sample-many-${i}`, i % 2 ? 'mission' : 'news', i % 2 ? (i % 4 === 1 ? 'abroad' : 'at-home') : 'camp', i % 2 ? (i % 8 === 1 ? ['news', 'extra-2'] : []) : ['mission'], i + 10);
  db.exec('COMMIT');
  run("UPDATE stories SET status='unpublished', rev=rev+1 WHERE slug='sample-many-3'");
  const approved = draft('Approved mission draft', 'mission', 'abroad');
  run("UPDATE drafts SET review_state='approved', review_version=updated_at WHERE id=?", approved);
  const timed = draft('Scheduled mission draft', 'mission', 'at-home'), lostRight = draft('Scheduled by the mission editor', 'mission', 'at-home');
  run('UPDATE drafts SET publish_at=?, publish_at_by=? WHERE id=?', now + 30 * DAY, sessions.admin.id, timed);
  run('UPDATE drafts SET publish_at=?, publish_at_by=? WHERE id=?', now + 30 * DAY, sessions.only.id, lostRight);
  const open = draft('Open tab draft', 'mission', 'abroad', ['kids']);
  const tabVersion = draftRow(open).updated_at;
  const revised = draft('Revised draft', 'mission', 'abroad', ['youth']);
  await save(revised, { section: 'features', area: '', extra: [] });
  run('UPDATE homepage_layout SET blocks=?, version=version+1 WHERE id=1', J([{ key: 'intro', visible: true }, { key: 'hero', visible: true }, { key: 'rail-bbbbbbbb', visible: true, section: 'mission' }, { key: 'topics', visible: true }]));
  run('INSERT INTO site_navigation(id,version,items,updated_at) VALUES(1,1,?,?)', J([{ id: 'home', label: 'Latest', href: '/', visible: true }, { id: 'mine', label: 'Our mission work', href: '/mission/', visible: true }]), now);

  r = await preview('mission', 'features');
  check('the preview counts what will move', r.status === 200 && r.text.includes('2002 stories') && r.text.includes('2 scheduled publishes') && r.text.includes('1 home page rail') && r.text.includes('1 section editor to review') && r.text.includes('1 website menu link') && r.text.includes('1 approval will stand'), `${errorOf(r)} ${[...r.text.matchAll(/<h3[^>]*>([^<]+)/g)].map((m) => m[1]).join(' | ')}`);
  check('it names the section editor who loses it, and the schedule that will stop', r.text.includes('Synthetic only: no section left, so Contributor rights only') && /Scheduled by the mission editor: will STOP/.test(r.text) && /Scheduled mission draft: stays scheduled/.test(r.text));
  check('the preview alone changes nothing', storyRow('sample-many-1').section === 'mission' && one('SELECT retired_at FROM added_sections WHERE key=?', 'mission').retired_at === null);
  r = await preview('mission', 'youth');
  check('a replacement that needs a category asks for each one it does not have', r.text.includes('name="area."') && r.text.includes('name="area.abroad"') && r.text.includes('name="area.at-home"'));
  r = await confirm('mission', 'youth', {}, r.fingerprint);
  check('and will not go ahead without them', r.status !== 303 && storyRow('sample-many-1').section === 'mission', r.status);
  // The page lists what will move before any category is picked; picking them must not count as a change.
  check('a section with categories is added to try that', (await add({ label: 'Choosing', key: 'choosing' })).status === 303);
  let pick = await preview('choosing', 'youth');
  check('choosing the categories on the preview and confirming goes through', (await confirm('choosing', 'youth', { '': 'pathfinders' }, pick.fingerprint)).status === 303, errorOf(pick));
  r = await preview('mission', 'features');
  const old = r.fingerprint;
  run("UPDATE stories SET rev=rev+1, title='Changed meanwhile' WHERE slug='sample-many-5'");
  r = await confirm('mission', 'features', {}, old);
  check('if anything changed since the preview, nothing moves and the list is shown again', r.status === 409 && errorOf(r).includes('Something changed') && /name="fingerprint"/.test(r.text) && storyRow('sample-many-1').section === 'mission', `${r.status} ${errorOf(r)}`);
  r = await preview('mission', 'features');
  check('a stale version is refused', (await confirm('mission', 'features', {}, r.fingerprint, version() - 1)).status === 409 && storyRow('sample-many-1').section === 'mission');
  check('one of the four original sections cannot be retired', (await preview('news', 'features')).text.includes('can be renamed, not retired'));
  const before = storyRow('sample-many-1'), beforeExtra = storyRow('sample-many-0'), stamps = all('SELECT slug,updated_at,published_at,edited_at FROM stories ORDER BY slug');
  await get('/features/');
  const began = Date.now();
  r = await confirm('mission', 'features', {}, r.fingerprint);
  const took = Date.now() - began;
  check(`the retirement goes through (2,002 stories, ${took} ms)`, r.status === 303 && r.location === '/admin/sections?into=features' && took < 20000, `${r.status} ${errorOf(r)}`);
  check('nothing is left in the retired section', !one("SELECT 1 FROM stories WHERE section='mission' OR instr(additional_sections,'\"mission\"') OR instr(extra_sections,'\"mission\"')") && !one("SELECT 1 FROM drafts WHERE section='mission' OR instr(additional_sections,'\"mission\"') OR instr(extra_sections,'\"mission\"')"));
  check('stories moved with their category dropped, lists without repeats, rev bumped', storyRow('sample-many-1').section === 'features' && !storyRow('sample-many-1').area && storyRow('sample-many-1').rev === before.rev + 1 && storyRow('sample-many-1').a === '["news"]' && storyRow('sample-many-1').x === '["extra-2"]' && storyRow('sample-many-0').a === '["features"]' && storyRow('sample-many-0').x === '[]' && storyRow('sample-many-0').rev === beforeExtra.rev + 1, J(storyRow('sample-many-1')) + J(storyRow('sample-many-0')));
  check('no story or draft time changed, so nothing lost its place', J(all('SELECT slug,updated_at,published_at,edited_at FROM stories ORDER BY slug')) === J(stamps) && draftRow(open).updated_at === tabVersion);
  const row = draftRow(approved);
  check('the approval stands and the schedules are kept', row.review_state === 'approved' && row.review_version === row.updated_at && draftRow(timed).publish_at && draftRow(lostRight).publish_at);
  check('the home page rail now shows the replacement', one('SELECT blocks FROM homepage_layout WHERE id=1').blocks.includes('"section":"features"') && !one('SELECT blocks FROM homepage_layout WHERE id=1').blocks.includes('mission'));
  check('the section editor lost the assignment and gained nothing', !all('SELECT 1 FROM user_sections WHERE user_id=?', sessions.only.id).length && (await get(`/admin/drafts/${agentId}`, 'only')).status === 404 && (await get('/admin/published', 'only')).status === 403);
  const audit = one("SELECT detail FROM audit_log WHERE action='sections.retire' ORDER BY id DESC LIMIT 1").detail;
  check('the audit entry holds keys and counts only', Object.keys(JSON.parse(audit)).sort().join() === 'assignments,drafts,key,rails,replacement,scheduled,stories,version' && !/Title|Synthetic/.test(audit), audit);
  r = await get('/features/');
  check('the cached page shows the moved stories at once', r.status === 200 && r.text.includes('sample-many-1'));
  check('the retired key can never be used again', (await post('/admin/sections/new', addFields({ label: 'Mission again', key: 'mission' }, 'review'))).status === 400);

  run('UPDATE drafts SET publish_at=? WHERE id IN (?,?)', Date.now() - 1000, timed, lostRight);
  for (let i = 0; i < 40 && (draftRow(timed).status !== 'published' || !one('SELECT publish_error e FROM drafts WHERE id=?', lostRight).e); i++) await delay(250);
  check('a scheduled publish runs afterwards, in the replacement', draftRow(timed).status === 'published' && storyRow(draftRow(timed).slug)?.section === 'features', J(draftRow(timed)));
  check('the one whose scheduler lost the right stops and says why', draftRow(lostRight).status === 'in_review' && !!one('SELECT publish_error e FROM drafts WHERE id=?', lostRight).e, J(one('SELECT publish_error, publish_fail_count FROM drafts WHERE id=?', lostRight)));

  // A publish that is still preparing when its section is retired: it read the draft before, and writes after.
  check('a section for the publish race', (await add({ label: 'Racing', key: 'racing' })).status === 303);
  const racing = draft('Publishing while retired', 'racing', '', []);
  fs.writeFileSync(publishHold, '');
  const publishing = post(`/api/admin/drafts/${racing}/publish`, [['version', String(draftRow(racing).updated_at)], ['confirm', 'yes']]);
  await delay(700);
  const during = await preview('racing', 'features');
  const retiredMeanwhile = await confirm('racing', 'features', {}, during.fingerprint);
  const stillWaiting = draftRow(racing).status !== 'published';
  fs.rmSync(publishHold);
  const finished = await publishing;
  const landed = draftRow(racing).slug && storyRow(draftRow(racing).slug);
  check('a publish already under way lands in the replacement, not in the retired section', retiredMeanwhile.status === 303 && stillWaiting && landed?.section === 'features', `${retiredMeanwhile.status} ${stillWaiting} ${finished.location} ${J(landed)}`);

  /* ---------- old addresses and old clients ---------- */
  const moves = async (url, to) => { const res = await get(url); return res.status === 301 && res.location === to; };
  check('old addresses answer 301 to the replacement', await moves('/mission/', '/features/') && await moves('/mission', '/features/') && await moves('/mission/abroad/', '/features/') && await moves('/mission/page/2/', '/features/page/2/') && await moves('/mission/abroad/page/2/', '/features/') && await moves('/mission/?q=1', '/features/?q=1'));
  const odd = await Promise.all(['/mission//evil.example/', '/mission/%2f%2fevil.example', '//mission/', '/mission/..%2f..%2fadmin'].map((u) => get(u)));
  check('and never somewhere else', odd.every((o) => !o.location || /^\/(features|youth)\//.test(o.location)), J(odd.map((o) => [o.status, o.location])));
  r = await save(open, { version: tabVersion, section: 'mission', area: 'abroad', extra: ['kids'], title: 'Saved from the old tab' });
  check('an editor tab opened before saves without a conflict and does not undo the move', r.status === 200 && draftRow(open).section === 'features' && draftRow(open).title === 'Saved from the old tab', `${r.status} ${r.text.slice(0, 200)}`);
  r = await api('/api/agent/stories', { title: 'Old agent key', body: BODY, section: 'mission', area: 'abroad', additionalSections: ['mission', 'news'], sourceUrl: 'https://example.org/old' }, AGENT);
  check('the agent’s old key is filed under the replacement', r.status === 201 && draftRow(r.data.id).section === 'features' && draftRow(r.data.id).a === '["news"]', J(r));
  r = await api('/api/publish', { newsletter: { name: 'Sample', issueDate: day(3) }, stories: [{ ref: 'z', title: 'Studio old key sample', author: 'Synthetic Author', section: 'mission', area: 'abroad', body: 'A made-up studio body.' }] }, STUDIO);
  check('Studio’s old key too', r.status === 200 && storyRow(r.data.stories?.[0]?.slug)?.section === 'features', J(r));
  check('search and the Studio list accept the old key as a filter', parsed(await get('/api/search?q=studio&section=mission')).ok === true && (await api('/api/stories?section=mission&limit=5', null, STUDIO)).status === 200);
  const submitOld = new FormData();
  for (const [k, v] of Object.entries({ name: 'Riley Sample', church: 'Example Hills Church', email: 'riley.sample@e2e-mail.com', title: 'Sample old form', body: 'A made-up sentence for the form. '.repeat(9), consent: 'yes', section: 'mission', area: 'abroad' })) submitOld.set(k, v);
  const oldSent = await fetch(`${BASE}/api/submit`, { method: 'POST', headers: { Accept: 'application/json', Origin: BASE }, body: submitOld });
  check('a public form left open sends to the replacement', oldSent.status === 200 && one("SELECT section FROM drafts WHERE title='Sample old form'")?.section === 'features', oldSent.status);
  const bulk = draft('Bulk old key draft', 'news', 'camp');
  r = await post('/admin/bulk', [['action', 'edit'], ['step', 'run'], ['id', String(bulk)], [`v_${bulk}`, String(draftRow(bulk).updated_at)], ['tick_section', '1'], ['e_section', 'mission|']]);
  check('a bulk edit posted with the old key files under the replacement', draftRow(bulk).section === 'features', `${r.status} ${J(draftRow(bulk))}`);
  const revisions = parsed(await get(`/api/admin/drafts/${revised}/revisions`, 'admin')).revisions ?? [];
  r = await post(`/api/admin/drafts/${revised}/revisions`, [['version', String(draftRow(revised).updated_at)], ['revisionId', String(revisions[0]?.id)]], 'admin', { Accept: 'application/json' });
  check('restoring a version that names the retired section uses the replacement', r.status === 200 && draftRow(revised).section === 'features' && draftRow(revised).a === '["youth"]', `${r.status} ${r.text.slice(0, 200)} ${J(draftRow(revised))}`);

  // A later retirement of the replacement: both old keys go straight to the newest one.
  check('a second section is added', (await add({ label: 'Outreach', key: 'outreach' })).status === 303);
  let p = await preview('extra-2', 'outreach');
  check('a section retired into an added one', (await confirm('extra-2', 'outreach', {}, p.fingerprint)).status === 303, errorOf(p));
  p = await preview('outreach', 'news', { '': 'churches' });
  check('and that one retired in turn', (await confirm('outreach', 'news', { '': 'churches' }, p.fingerprint)).status === 303, errorOf(p));
  check('old addresses never chain', await moves('/extra-2/', '/news/') && await moves('/outreach/', '/news/') && one("SELECT replaced_by FROM added_sections WHERE key='extra-2'").replaced_by === 'news');
  /* ===================== found by review ===================== */
  {
    const retire = async (key, to, areas = {}) => { const p = await preview(key, to, areas); const done = await confirm(key, to, areas, p.fingerprint); assert.equal(done.status, 303, `retiring ${key}: ${errorOf(done)}`); };
    const make = async (key, more = {}) => { const done = await add({ label: key[0].toUpperCase() + key.slice(1), key, ...more }); assert.equal(done.status, 303, `adding ${key}: ${errorOf(done)}`); };
    const role = async (who, sectionKeys) => { const done = await post('/admin/editors', [['action', 'role'], ['id', String(sessions[who].id)], ['role', 'section'], ['sections', sectionKeys]]); assert.equal(done.status, 200, errorOf(done)); };

    // M3: the preview uses the publish's own rules, the last person to change the draft included.
    await make('sched'); await role('only', 'sched');
    const byEditor = draft('Changed by the section editor', 'sched', '', []);
    const ownerGone = draft('Scheduled over a story there', 'news', 'camp', []), overLive = draft('Changed over a story there', 'news', 'camp', []);
    const stays = draft('Scheduled and unaffected', 'sched', '', []);
    story('sample-sched-live', 'sched', ''); story('sample-sched-live-two', 'sched', '');
    run("UPDATE drafts SET slug='sample-sched-live' WHERE id=?", ownerGone); run("UPDATE drafts SET slug='sample-sched-live-two' WHERE id=?", overLive);
    const later = Date.now() + 30 * DAY;
    for (const [id, by, last] of [[byEditor, 'admin', 'only'], [ownerGone, 'only', 'only'], [overLive, 'admin', 'only'], [stays, 'admin', 'admin']]) run('UPDATE drafts SET publish_at=?, publish_at_by=?, updated_by=? WHERE id=?', later, sessions[by].id, sessions[last].id, id);
    let r = await preview('sched', 'features');
    const says = (title) => new RegExp(`${title}: ([^<]*)`).exec(r.text)?.[1] ?? 'not listed';
    check('the preview gives the true reason each schedule will stop', /last person to change it/.test(says('Changed by the section editor')) && /person who scheduled it/.test(says('Scheduled over a story there')) && /last person to change it/.test(says('Changed over a story there')) && /stays scheduled/.test(says('Scheduled and unaffected')), [byEditor, ownerGone, overLive, stays].map((id) => says(draftRow(id).title)).join(' | '));
    await retire('sched', 'features');
    run('UPDATE drafts SET publish_at=? WHERE id IN (?,?,?,?)', Date.now() - 1000, byEditor, ownerGone, overLive, stays);
    const why = (id) => one('SELECT publish_error e FROM drafts WHERE id=?', id).e;
    for (let i = 0; i < 40 && !(why(byEditor) && why(ownerGone) && why(overLive) && draftRow(stays).status === 'published'); i++) await delay(250);
    check('and that is what then happens', why(byEditor) === 'schedule_changed_not_allowed' && why(ownerGone) === 'schedule_owner_not_allowed' && why(overLive) === 'schedule_changed_not_allowed' && draftRow(stays).status === 'published', J([why(byEditor), why(ownerGone), why(overLive), draftRow(stays).status]));
    run('UPDATE drafts SET publish_at=NULL WHERE id IN (?,?,?)', byEditor, ownerGone, overLive);

    // L1: a bulk "remove" posted with a retired key must not remove the replacement.
    const keeps = draft('Also in features', 'news', 'camp', ['features', 'youth']);
    r = await post('/admin/bulk', [['action', 'edit'], ['step', 'run'], ['id', String(keeps)], [`v_${keeps}`, String(draftRow(keeps).updated_at)], ['tick_remove', '1'], ['e_remove', 'sched']]);
    check('a bulk remove of a retired section is refused, and the replacement stays', /since been retired/.test(r.text) && draftRow(keeps).a === '["features","youth"]', `${r.status} ${draftRow(keeps).a}`);

    // L2 and L9: the retire page.
    await make('pageful');
    r = await preview('pageful', 'youth');
    check('“Show what will move” does not wait for the category boxes', /value="preview" formnovalidate/.test(r.text));
    check('the preview lists only what is affected, and says the rest is not', !/<h3[^>]*>0 /.test(r.text) && r.text.includes('nothing else is affected') && r.text.indexOf('id="retire-final"') > r.text.indexOf('name="fingerprint"') && /id="retire-final"[^>]*><strong[^>]*>This cannot be undone/.test(r.text));
    await retire('pageful', 'news', { '': 'camp' });

    // L3: the replacement's own rail is hidden and the retired one is shown.
    await make('railed');
    run('UPDATE homepage_layout SET blocks=?, version=version+1 WHERE id=1', J([{ key: 'intro', visible: true }, { key: 'rail-hidden00', visible: false, section: 'features' }, { key: 'hero', visible: true }, { key: 'rail-shown000', visible: true, section: 'railed' }]));
    r = await preview('railed', 'features');
    check('the preview says the shown rail takes the hidden one’s place', r.text.includes('in place of the hidden rail'));
    await retire('railed', 'features');
    const rails = JSON.parse(one('SELECT blocks FROM homepage_layout WHERE id=1').blocks).filter((b) => b.section === 'features');
    check('a visible rail is left', J(rails) === J([{ key: 'rail-shown000', visible: true, section: 'features' }]), J(rails));

    // L4: a stored category nobody knows, where the replacement requires one.
    await make('odd');
    story('sample-odd-area', 'odd', 'bogus');
    await retire('odd', 'youth', { '': 'pathfinders' });
    check('an unrecognized stored category becomes the one chosen for no category', storyRow('sample-odd-area').section === 'youth' && storyRow('sample-odd-area').area === 'pathfinders', J(storyRow('sample-odd-area')));

    // L7: a Studio republish under way while its section is retired.
    await make('studiorace');
    const studio = (body) => api('/api/publish', { newsletter: { name: 'Sample', issueDate: day(3) }, stories: [{ ref: 'r', title: 'Studio race sample', author: 'Synthetic Author', section: 'studiorace', body }] }, STUDIO);
    const first = await studio('A made-up studio body.');
    const slug = first.data.stories?.[0]?.slug;
    fs.writeFileSync(publishHold, '');
    const again = studio('A made-up studio body, sent again.');
    await delay(700);
    await retire('studiorace', 'features');
    fs.rmSync(publishHold);
    const sentAgain = await again;
    const record = one('SELECT section FROM drafts WHERE slug=?', slug);
    check('a Studio publish under way files the story and its closed draft under the replacement', sentAgain.status === 200 && storyRow(slug).section === 'features' && record.section === 'features', `${sentAgain.status} ${storyRow(slug).section} ${record.section}`);

    // L8: an Undo of "link existing stories" survives the rev the retirement moves.
    await make('linked');
    story('sample-linked', 'linked', '');
    const batch = (kind) => Number(run('INSERT INTO profile_link_batches(kind,profile_id,created_by,created_at) VALUES(?,1,?,?)', kind, sessions.admin.id, now).lastInsertRowid);
    for (const kind of ['author', 'church']) run('INSERT INTO profile_link_items(batch_id,slug,rev) VALUES(?,?,?)', batch(kind), 'sample-linked', storyRow('sample-linked').rev);
    await retire('linked', 'features');
    check('open link steps of both kinds move with the story’s revision', all("SELECT rev FROM profile_link_items WHERE slug='sample-linked'").map((x) => x.rev).join() === `${storyRow('sample-linked').rev},${storyRow('sample-linked').rev}`, J(all('SELECT rev FROM profile_link_items')));

    // A public form left open whose story can't simply follow.
    await make('closing');
    await make('members', { submittable: false });
    await retire('closing', 'members');
    const old = new FormData();
    for (const [k, v] of Object.entries({ name: 'Riley Sample', church: 'Example Hills Church', email: 'riley.sample@e2e-mail.com', title: 'Sample stranded form', body: 'A made-up sentence for the form. '.repeat(9), consent: 'yes', section: 'closing' })) old.set(k, v);
    const answer = await (await fetch(`${BASE}/api/submit`, { method: 'POST', headers: { Accept: 'application/json', Origin: BASE }, body: old })).json();
    check('an old form whose story cannot follow is told which section closed and what to do', answer.ok === false && answer.error.includes('“Closing” is no longer a section') && answer.error.includes('choose another section and send again'), J(answer));
    await retire('members', 'news', { '': 'camp' });

    // L5 and L6: what an earlier release can leave behind is put right when this one starts again, once.
    await make('keepme'); await make('goner');
    await retire('goner', 'youth', { '': 'adventurers' });
    story('sample-leftover', 'news', 'camp');
    run("UPDATE stories SET additional_sections='[\"goner\",\"keepme\"]', rev=rev+1 WHERE slug='sample-leftover'");
    const restored = draft('Restored into a retired section', 'news', '', []);
    run("UPDATE drafts SET section='goner', area='', extra_sections=NULL, additional_sections='[\"keepme\"]' WHERE id=?", restored);
    const rev = storyRow('sample-leftover').rev, stamp = draftRow(restored).updated_at;
    const restart = async () => { await stop(server); server = start(ROOT, 0, DATA, 'restarted', { STORY_SYNC_TEST: '1', PUBLISH_TEST_HOLD_FILE: publishHold }); assert.ok(await server.ready); };
    await restart();
    const tidy = () => J([storyRow('sample-leftover'), draftRow(restored)]);
    check('starting again moves them where they belong, with no times changed', storyRow('sample-leftover').a === '["youth"]' && storyRow('sample-leftover').x === '["keepme"]' && storyRow('sample-leftover').rev === rev + 1 && draftRow(restored).section === 'youth' && draftRow(restored).area === 'adventurers' && draftRow(restored).x === '["keepme"]' && draftRow(restored).updated_at === stamp, tidy());
    const once = tidy();
    await restart();
    check('and doing it again changes nothing', tidy() === once, tidy());
    await retire('keepme', 'news', { '': 'camp' });
  }
  check('nothing was logged as a failure', !bad().length, bad().join('\n     '));

  /* ===================== the browser: no JavaScript, phone and desktop ===================== */
  if (!process.env.PLAYWRIGHT_ROOT) skip('the browser checks, because PLAYWRIGHT_ROOT is not set');
  else if (findPlaywright()) {
    const { chromium } = createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json'))('playwright');
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
    const shots = process.env.SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
    const axe = [], wide = [], small = [];
    const look = async (tab, name, width, script) => {
      const over = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (over > 0) wide.push(`${name} ${width}: ${over}px`);
      const tiny = await tab.evaluate(() => [...document.querySelectorAll('main .step-card button, main .step-card input:not([type=hidden]):not([type=checkbox]), main .step-card select, main .sections-retire, main .sections-actions a')].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5).map((e) => e.outerHTML.slice(0, 60)));
      small.push(...tiny.map((t) => `${name} ${width}: ${t}`));
      if (shots && [390, 1280].includes(width)) await tab.screenshot({ path: path.join(shots, `${name}-${width}.png`), fullPage: name !== 'sections' });
      if (script && process.env.AXE_JS) { await tab.addScriptTag({ path: process.env.AXE_JS }); axe.push(...await tab.evaluate(async () => (await window.axe.run(document.querySelector('main'))).violations.map((v) => `${v.id} ${v.nodes[0]?.html.slice(0, 80)}`))).map?.((v) => v); }
    };
    const long = 'An unusually long section name here';
    // A preview with something in every list, to look at and to measure.
    {
      assert.equal((await add({ label: 'Community Service', key: 'service', categories: 'Food bank\nDisaster relief' })).status, 303);
      story('sample-service-one', 'service', 'food-bank', [], 2, 'Sample pantry opens on a second evening');
      story('sample-service-two', 'news', 'camp', ['service'], 3, 'Sample camp volunteers pack meals');
      const later = Date.now() + 20 * DAY, timed = draft('Sample drive announced for spring', 'service', 'disaster-relief');
      run('UPDATE drafts SET publish_at=?, publish_at_by=? WHERE id=?', later, sessions.admin.id, timed);
      assert.equal((await post('/admin/editors', [['action', 'role'], ['id', String(sessions.only.id)], ['role', 'section'], ['sections', 'service']])).status, 200);
      run('UPDATE homepage_layout SET blocks=?, version=version+1 WHERE id=1', J([{ key: 'intro', visible: true }, { key: 'hero', visible: true }, { key: 'rail-service00', visible: true, section: 'service' }]));
      run('DELETE FROM site_navigation');
      run('INSERT INTO site_navigation(id,version,items,updated_at) VALUES(1,1,?,?)', J([{ id: 'home', label: 'Latest', href: '/', visible: true }, { id: 'serve', label: 'Serving neighbors', href: '/service/', visible: true }]), Date.now());
      for (const width of [390, 1280]) {
        const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
        await context.addCookies([{ name: '__Host-imc_session', value: sessions.admin.token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
        const tab = await context.newPage();
        await tab.goto(`${BASE}/admin/sections/retire?key=service`);
        await tab.selectOption('select[name=to]', 'youth');
        await tab.click('button[value=preview]');
        await tab.waitForSelector('input[name=fingerprint]', { state: 'attached' });
        const gap = await tab.evaluate(() => document.querySelector('.step-result').getBoundingClientRect().top - document.querySelector('button[value=preview]').getBoundingClientRect().bottom);
        check(`${width}px: the result heading stands clear of the button above it`, gap >= 20, gap);
        // Choosing another replacement with a category box still empty must not be blocked.
        await tab.selectOption('select[name=to]', 'features');
        await tab.click('button[value=preview]');
        await tab.waitForSelector('h2.step-result:has-text("into Features")', { timeout: 10000 });
        check(`${width}px: another replacement can be previewed with category boxes still empty`, true);
        await tab.selectOption('select[name=to]', 'youth');
        await tab.click('button[value=preview]');
        await tab.waitForSelector('h2.step-result:has-text("into Youth")');
        await look(tab, 'retire-full', width, true);
        await context.close();
      }
      run('DELETE FROM site_navigation');
      const p = await preview('service', 'news', { '': 'camp', 'food-bank': 'camp', 'disaster-relief': 'camp' });
      assert.equal((await confirm('service', 'news', { '': 'camp', 'food-bank': 'camp', 'disaster-relief': 'camp' }, p.fingerprint)).status, 303, errorOf(p));
    }
    for (const [width, script] of [[360, false], [390, false], [768, false], [1024, true], [1280, true], [390, true]]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: script, reducedMotion: 'reduce' });
      await context.addCookies([{ name: '__Host-imc_session', value: sessions.admin.token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
      const tab = await context.newPage();
      const key = `long-${width}-${script ? 'js' : 'plain'}`;
      await tab.goto(`${BASE}/admin/sections/new`);
      await tab.fill('input[name=label]', `${long} ${width}${script ? 'j' : 'p'}`);
      await tab.fill('textarea[name=blurb]', 'A made-up description.');
      await tab.fill('input[name=key]', key);
      await look(tab, 'add-section', width, script);
      await tab.click('button[value=review]');
      await tab.waitForSelector('h2:has-text("Check the new section")');
      const focused = await tab.evaluate(() => document.activeElement?.tagName);
      check(`${width}px ${script ? 'with' : 'without'} JavaScript: the review step puts focus on its heading`, focused === 'H2', focused);
      await look(tab, 'add-review', width, script);
      await tab.click('button[value=confirm]');
      await tab.waitForURL(/\/admin\/sections\?added=/, { timeout: 10000 }).catch(async (e) => { console.log('STUCK', tab.url(), (await tab.locator('main').innerText()).slice(0, 900)); throw e; });
      await look(tab, 'sections', width, script);
      await tab.goto(`${BASE}/${key}/`);
      await look(tab, 'empty-section', width, script);
      await tab.goto(`${BASE}/admin/sections/retire?key=${key}`);
      await tab.selectOption('select[name=to]', 'youth');
      await tab.click('button[value=preview]');
      await tab.waitForSelector('input[name=fingerprint]', { state: 'attached' });
      for (const select of await tab.locator('select[name^="area."]').all()) await select.selectOption('youth');
      await look(tab, 'retire-preview', width, script);
      await tab.click('button[value=confirm]');
      await tab.waitForURL(/\/admin\/sections\?into=youth/, { timeout: 10000 }).catch(async (e) => { console.log('STUCK', tab.url(), (await tab.locator('main').innerText()).slice(0, 1500)); throw e; });
      check(`${width}px ${script ? 'with' : 'without'} JavaScript: a section is added and retired`, one('SELECT replaced_by FROM added_sections WHERE key=?', key)?.replaced_by === 'youth');
      await context.close();
    }
    // Twelve sections with long names on the public site, and the two pages built ahead of time that fill themselves in.
    let full = 0;
    run('DELETE FROM site_navigation'); // the default menu, with every section in it (adding one clears the page cache)
    while (one('SELECT COUNT(*) n FROM added_sections WHERE retired_at IS NULL').n < 8) { full++; assert.equal((await add({ label: `A rather long public section name ${full}`, key: `public-${full}`, categories: 'One category\nAnother category', areaRequired: full === 1, submittable: true })).status, 303, `public-${full}`); }
    for (const width of [360, 390, 768, 1024, 1280]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
      const tab = await context.newPage(); const errors = []; tab.on('pageerror', (e) => errors.push(e.message));
      for (const [url, name] of [['/', 'home'], ['/public-1/', 'twelve-section'], ['/submit/', 'submit'], ['/search/', 'search']]) {
        await tab.goto(BASE + url, { waitUntil: 'networkidle' });
        const over = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (over > 0) wide.push(`public ${name} ${width}: ${over}px`);
        if (shots && [390, 1280].includes(width)) await tab.screenshot({ path: path.join(shots, `public-${name}-${width}.png`), fullPage: false });
        if (name === 'home' && width === 1280) check('the default menu in the header holds all twelve sections and the three fixed links', await tab.locator('header [data-navigation-items]').first().locator('a').count() === 15, await tab.locator('header [data-navigation-items]').first().locator('a').count());
        if (name === 'submit' && width === 390) {
          await tab.selectOption('select[name=section]', 'public-1');
          check('the submit form, built ahead of time, offers an added section and its categories', await tab.locator('select[name=area] option', { hasText: 'One category' }).count() === 1);
        }
        if (name === 'search' && width === 390) check('the search page, built ahead of time, lists added sections with their links', await tab.locator('.search-section-links a[href="/public-1/"]').count() === 1 && await tab.locator('#search-section option[value="public-1"]').count() === 1 && await tab.locator('.search-section-links li').count() === 12);
      }
      check(`${width}px: no script errors on the public pages`, !errors.length, errors.join('; '));
      await context.close();
    }
    {
      // Section accents (issue #196): the original sections have their own colors; an added one keeps the ordinary one.
      const rules = async () => {
        const context = await browser.newContext(); const tab = await context.newPage(); // a fresh one: pages are cached for a minute
        const out = {};
        for (const key of ['news', 'public-2']) {
          await tab.goto(`${BASE}/${key}/`, { waitUntil: 'networkidle' });
          out[key] = await tab.evaluate(() => getComputedStyle(document.querySelector('.page-head')).borderBottomColor);
        }
        await context.close();
        return out;
      };
      const off = await rules();
      const saved = await post('/admin/appearance', [['version', String(one('SELECT version FROM site_appearance WHERE id=1')?.version ?? 0)], ['theme', 'current'], ['section_accents', 'on']]);
      const on = await rules();
      check('with section accents on, News takes its own color and an added section keeps the ordinary one', saved.status === 200 && on['public-2'] === off['public-2'] && on.news !== off.news, `${saved.status} ${J(off)} ${J(on)}`);
    }
    {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await context.addCookies([{ name: '__Host-imc_session', value: sessions.admin.token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
      const tab = await context.newPage(), id = draft('Sample category draft', 'news', 'camp');
      await tab.goto(`${BASE}/admin/drafts/${id}`, { waitUntil: 'networkidle' });
      const saved = tab.waitForResponse((res) => res.url().endsWith(`/drafts/${id}/save`), { timeout: 30000 });
      await tab.locator('[data-ed-tab="settings"], #ed-tab-settings, [aria-controls*="settings"]').first().click().catch(() => {});
      await tab.selectOption('#f-section', 'public-1');
      await (await saved).finished();
      check('the editor offers an added section’s categories and picks one where it is required', draftRow(id).section === 'public-1' && draftRow(id).area === 'one-category' && draftRow(id).x === '[]', J(draftRow(id)));
      await context.close();
    }
    check('no page scrolls sideways at 360 to 1280px', !wide.length, wide.join('; '));
    check('every control on the new pages is at least 44px high', !small.length, small.slice(0, 5).join('; '));
    if (process.env.AXE_JS) check('axe finds nothing on the new pages', !axe.length, [...new Set(axe)].slice(0, 5).join('; ')); else skip('axe, because AXE_JS is not set');
    await browser.close();
  }

  /* ===================== rolling back and forward ===================== */
  // The browser checks filled all twelve places; make room.
  if (one('SELECT COUNT(*) n FROM added_sections WHERE retired_at IS NULL').n === 8) {
    const asked = [...(await preview('public-8', 'news')).text.matchAll(/name="area\.([^"]*)"/g)].map((m) => [m[1], 'camp']);
    const room = await preview('public-8', 'news', Object.fromEntries(asked));
    const done = await confirm('public-8', 'news', Object.fromEntries(asked), room.fingerprint);
    assert.equal(done.status, 303, errorOf(done));
  }
  check('a section for the rollback checks', (await add({ label: 'Harvest', key: 'harvest' })).status === 303);
  story('sample-harvest', 'harvest', '', [], 1, 'Sample harvest story');
  story('sample-also', 'news', 'camp', ['harvest'], 1, 'Sample story also in harvest');
  const unpublished = draft('Draft for the older release', 'news', 'camp', ['harvest']);
  run('DELETE FROM homepage_layout'); run('DELETE FROM site_navigation');
  story('sample-rescue', 'harvest', '', [], 1, 'Sample story to bring back');
  // The menu an administrator saved, as full as it can be: every earlier release must still read and edit it.
  for (let i = 1; one('SELECT COUNT(*) n FROM added_sections WHERE retired_at IS NULL').n < 6; i++) assert.equal((await add({ label: `Menu filler ${i}`, key: `filler-${i}` })).status, 303);
  const restored = await post('/admin/navigation', [['version', '0'], ['action', 'reset']]);
  check('a full saved menu for the rollback', restored.status === 200 && JSON.parse(one('SELECT items FROM site_navigation WHERE id=1').items).length === 12, errorOf(restored));
  await stop(server); db.close();
  const PAGES = ['/', '/news/', '/news/camp/', '/features/', '/youth/', '/kids/', '/stories/sample-news/', '/stories/sample-also/', '/announcements/', '/issues/', '/issues/1/', '/rss.xml', '/stories.json', '/api/navigation'];
  for (const ref of [TOLERANT, ...(process.env.OLD_REFS ?? '2e65bca 8485f74').split(' ').filter(Boolean)]) {
    const dir = release(ref);
    if (!dir) { skip(`rollback to ${ref}, which is not in this checkout`); continue; }
    const copy = path.join(scratch, `back-${ref}`); fs.cpSync(DATA, copy, { recursive: true });
    db = openDatabase(copy);
    const old = start(dir, 1, copy, `back-${ref}`); check(`${ref} starts on the data`, await old.ready);
    const answers = []; for (const u of PAGES) answers.push([u, (await get(u, null, OTHER)).status]);
    check(`${ref}: every public page and feed answers 200`, answers.every(([, s]) => s === 200), J(answers.filter(([, s]) => s !== 200)));
    const harvest = await get('/stories/sample-harvest/', null, OTHER);
    const menuPage = await get('/admin/navigation', 'admin', OTHER);
    const menuItems = JSON.parse(one('SELECT items FROM site_navigation WHERE id=1').items);
    const resaved = await post('/admin/navigation', [['version', String(one('SELECT version FROM site_navigation WHERE id=1').version)], ['action', 'save'], ...menuItems.flatMap((it, i) => [[`id.${i}`, it.id], [`label.${i}`, it.label], [`href.${i}`, it.href], [`order.${i}`, String(i + 1)], [`visible.${i}`, 'on']])], 'admin', {}, OTHER);
    check(`${ref}: the saved menu opens and saves there`, complete(menuPage) && resaved.status === 200 && JSON.parse(one('SELECT items FROM site_navigation WHERE id=1').items).length === 12, `${menuPage.status} ${resaved.status} ${errorOf(resaved)}`);
    // The emergency step in docs/STORAGE.md: Published, tick the story, Edit fields, choose Section and category.
    const listed = (await get('/admin/published?q=bring+back', 'admin', OTHER)).text.includes('value="sample-rescue"');
    const rescued = await post('/admin/bulk', [['action', 'editstory'], ['step', 'run'], ['slug', 'sample-rescue'], ['tick_section', '1'], ['e_section', 'news|camp']], 'admin', {}, OTHER);
    const page = await get('/stories/sample-rescue/', null, OTHER);
    check(`${ref}: the documented emergency step brings a story back`, listed && storyRow('sample-rescue').section === 'news' && page.status === 200 && page.text.includes('Sample story to bring back'), `${listed} ${rescued.status} ${storyRow('sample-rescue').section} ${page.status}`);
    if (ref === TOLERANT) check(`${ref}: a story in an added section has its page`, harvest.status === 200 && harvest.text.includes('Sample harvest story'), harvest.status);
    else check(`${ref}: as recorded, a story whose own section is added has a blank page`, harvest.status === 404 && harvest.text === '', `${harvest.status} ${harvest.text.length}`);
    check(`${ref}: a story also listed in an added section is shown as usual`, (await get('/stories/sample-also/', null, OTHER)).text.includes('Sample story also in harvest'));
    // The older release publishes a draft that lists an added section.
    const published = await post(`/api/admin/drafts/${unpublished}/publish`, [['version', String(draftRow(unpublished).updated_at)], ['confirm', 'yes']], 'admin', {}, OTHER);
    const slug = one('SELECT slug FROM drafts WHERE id=?', unpublished).slug;
    check(`${ref}: a draft published there keeps its added section on the story`, !!slug && storyRow(slug)?.x === '["harvest"]', `${published.status} ${published.location} ${J(slug && storyRow(slug))}`);
    // The older release opens a live story for editing: its draft knows nothing of the new column.
    await post('/api/admin/stories/edit', [['slug', 'sample-also']], 'admin', {}, OTHER);
    const reopened = one("SELECT id, extra_sections x FROM drafts WHERE slug='sample-also'");
    check(`${ref}: a draft made there leaves the new column unset`, !!reopened && reopened.x === null, J(reopened));
    if (ref === '2e65bca') {
      const f = [['version', String(version())], ['page_user', String(sessions.admin.id)], ['action', 'confirm']];
      for (const s of (await api('/api/publish', null, STUDIO, OTHER)).data.sections) { f.push(['section', s.key], [`label.${s.key}`, s.label], [`short.${s.key}`, s.label.slice(0, 20)], [`blurb.${s.key}`, 'Changed on the older release.'], [`submittable.${s.key}`, '1']); (s.areas ?? []).forEach((a, i) => f.push([`areaKey.${s.key}.${i}`, a.key], [`areaLabel.${s.key}.${i}`, a.label])); }
      const saved = await post('/admin/sections', f, 'admin', {}, OTHER);
      check(`${ref}: saving Sections there cannot delete the added definitions`, saved.status === 200 && !!one("SELECT 1 FROM added_sections WHERE key='harvest' AND retired_at IS NULL"), `${saved.status} ${errorOf(saved)}`);
    }
    await stop(old); db.close();
    // Forward again, on what the older release left.
    const forward = start(ROOT, 0, copy, `forward-${ref}`); db = openDatabase(copy);
    check(`forward after ${ref}: the server starts`, await forward.ready);
    check(`forward after ${ref}: the added section, its stories and the new one are all there`, (await get('/harvest/')).text.includes('Sample harvest story') && (await get('/harvest/')).text.includes('Sample story also in harvest') && (await get('/harvest/')).text.includes('Draft for the older release') && complete(await get('/stories/sample-harvest/')));
    const reopenedPage = await get(`/admin/drafts/${reopened?.id}`, 'admin');
    check(`forward after ${ref}: that draft shows the story’s added section, ticked`, /name="additionalSections" value="harvest" checked/.test(reopenedPage.text), /value="harvest"[^>]*>/.exec(reopenedPage.text)?.[0]);
    const republished = await post(`/api/admin/drafts/${reopened?.id}/publish`, [['version', String(draftRow(reopened.id).updated_at)], ['confirm', 'yes']]);
    check(`forward after ${ref}: publishing it keeps the story in the added section`, storyRow('sample-also').x === '["harvest"]', `${republished.status} ${republished.location} ${J(storyRow('sample-also'))}`);
    await stop(forward); db.close();
  }
} finally {
  for (const s of servers) await stop(s);
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${checks} checks passed${failed.length ? `, ${failed.length} FAILED:\n  ${failed.join('\n  ')}` : ''}${notes.length ? `; skipped: ${notes.join('; ')}` : ''}`);
if (failed.length) process.exit(1);
