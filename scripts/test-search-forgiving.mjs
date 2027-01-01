#!/usr/bin/env node
// Reader search that forgives mistakes (issue #262), against the BUILT server: (1) the pure rules, (2) a database made by
// the release before answers the same searches in the same order after upgrading, (3) typing mistakes and what is never
// suggested, words that mean the same, the chosen first result, the section filter, (4) who may change the settings,
// (5) searches that found nothing: off, on, what is never kept, limits, audit and logs, (6) the page and the screen in a
// browser at 360, 390 and 1280px, (7) 5,000 stories: how long the server is held, (8) the release before on the newer
// database. Throwaway DATA_DIR, synthetic data only, no network, no email.
//   npm run build
//   node scripts/test-search-forgiving.mjs    # from the repo root; PORT (default 35010, also PORT+1)
// ONLY=timing runs part 7 alone. BASE_REF (default 86b6f52, the last commit before this) is the release before; BASE_ROOT uses an already built checkout of it.
// Browser parts need playwright (PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1); SHOTS=<folder> saves screenshots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { ftsQuery, parseQuery } from '../src/lib/search.ts';
import { cleanGroup, editDistance, expandedQuery, isCrawler, missWords, readSearchSettings, segments, slugFrom } from '../src/lib/search-words.ts';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 35010), OLD_PORT = PORT + 1;
const BASE = `http://localhost:${PORT}`, OLD = `http://localhost:${OLD_PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-forgiving-'));
const dataDir = path.join(scratch, 'data'), bigDir = path.join(scratch, 'data-big');
const SHOTS = process.env.SHOTS || '';
let passes = 0, fails = 0, db, browser;
const logs = [], servers = new Map();
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${String(extra).slice(0, 700)}`); } return ok; };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const info = (line) => console.log(`INFO  ${line}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);

async function start(root, port, dir, extra = {}) {
  await stop(port);
  const s = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), NODE_ENV: 'production', DATA_DIR: dir, SITE_URL: BASE, TRUST_PROXY: 'true', AUTH_SECRET: 'synthetic-forgiving-' + 's'.repeat(40), RESEND_API_KEY: '', EMAIL_API_URL: '', PUBLISH_TOKEN: '', AGENT_API_TOKEN: '', TURNSTILE_SECRET_KEY: '', DISCORD_WEBHOOK_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', STORY_SYNC_TEST: '1', SEARCH_REPAIR_TEST_MS: '0', SEARCH_LOG_FLUSH_MS: '30', NO_PROXY: 'localhost,127.0.0.1', ...extra },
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

// ---------- requests ----------
const P = {};
let visitor = 0;
const nextIp = () => `203.0.${(visitor >> 8) & 255}.${visitor++ & 255}`; // its own address each time: the rate limit is not what is tested
async function req(who, method, url, fields, { base = BASE, origin, headers = {} } = {}) {
  const h = { 'X-Forwarded-For': nextIp(), ...headers, ...(who ? { Cookie: `__Host-imc_session=${P[who].token}` } : {}) };
  if (method !== 'GET') h.Origin = origin ?? BASE;
  let body;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(base + url, { method, headers: h, body, redirect: 'manual' });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch { /* a page */ }
  return { status: res.status, text, data, loc: res.headers.get('location') ?? '', headers: res.headers };
}
const get = (url, who, o) => req(who, 'GET', url, undefined, o);
const search = async (query, extra = {}, o) => (await get(`/api/search?${new URLSearchParams({ q: query, ...extra })}`, null, o)).data;
const slugs = (d) => (d?.results ?? []).map((r) => r.slug);
const ready = async (base = BASE) => { for (let i = 0; i < 600; i++) { if ((await search('synthetic', {}, { base }))?.ok) return true; await sleep(200); } return false; };
/** Stories written by this script reach the index on a later request (the repair), so wait until they are found. */
const found = async (query, slug) => { for (let i = 0; i < 60; i++) { if (slugs(await search(query, { exact: '1' })).includes(slug)) return true; await sleep(100); } return false; };

// ---------- synthetic data ----------
function person(key, role = 'editor', roleId = null) {
  const now = Date.now(), token = randomBytes(32).toString('base64url');
  const id = Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, 'full', 'active', ?, ?, ?)", `${key}@e2e-mail.com`, `Synthetic ${key}`, role, now, now, now).lastInsertRowid);
  if (roleId) run('UPDATE users SET role_id = ? WHERE id = ?', roleId, id);
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', createHash('sha256').update(token).digest('hex'), id, now, now, now + 10 * 86_400_000, now);
  P[key] = { id, token };
}
function story(slug, title, body, { section: sec = 'news', area = 'churches', date = '2026-11-01', status = 'live', draft = 0, announcement = null, updated = Date.now() } = {}) {
  run('INSERT INTO stories (slug, title, dek, section, area, author, church, date, body, status, source, published_at, updated_at, draft, announcement) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, \'editor\', ?, ?, ?, ?)',
    slug, title, 'A made-up summary.', sec, area, 'Pat Example', 'Synthetic Hill', date, body, status, updated, updated, draft, announcement);
}
function seed() {
  story('garden-story', 'The school garden grows', 'Synthetic neighbours planted a garden with beans and squash.', { date: '2026-11-05' });
  story('gardening-club', 'A gardening club starts', 'Synthetic volunteers meet for gardening on Sundays.', { date: '2026-11-04', section: 'youth', area: '' });
  story('children-choir', 'Children sing in a choir', 'Synthetic children practised their choir songs for the neighbours.', { date: '2026-11-03', section: 'kids', area: '' });
  story('kids-day', 'Kids day at the hall', 'Synthetic kids painted a mural.', { date: '2026-11-02', section: 'features', area: '' });
  story('supper', 'A community meal', 'Synthetic cooks served a meal to the whole street.', { date: '2026-11-01' });
  story('garden-supper', 'Supper in the garden', 'Synthetic food was served outside in the garden.', { date: '2026-10-01' });
  // Never to be suggested or shown.
  story('secret-draft', 'Zeppelin plans', 'A zeppelin that nobody has published yet.', { draft: 1 });
  story('taken-down', 'Xylophone evening', 'A xylophone evening that was unpublished.', { status: 'unpublished' });
  story('notice-marimba', 'Marimba notice', 'A marimba will be played.', { announcement: JSON.stringify({ kind: 'announcement', links: [] }) });
  const now = Date.now();
  run('INSERT INTO pages (slug, content, live, live_slug, live_content, published_at, first_published_at, created_at, updated_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)',
    'contact-us', '{}', 'contact-us', JSON.stringify({ title: 'Contact us', description: '', body: 'Write to the synthetic office about the meal.', blocks: [], photos: [] }), now, now, now, now);
}
const QUERIES = [['garden'], ['gard'], ['children choir'], ['meal'], ['synthetic'], ['pat example'], ['garden', { section: 'youth' }], ['gardn', {}], ['zeppelin'], ['xylophone'], ['nothing whatever']];
async function answers(base = BASE) {
  const out = {};
  for (const [query, extra = {}] of QUERIES) out[`${query} ${JSON.stringify(extra)}`] = await search(query, extra, { base });
  return out;
}
/** What a release before answers: without the field added since. */
const asBefore = (d) => { const { corrected, ...rest } = d ?? {}; return JSON.stringify(corrected ? { ...rest, total: 0, results: [] } : rest); };

// ---------- the screen ----------
const version = () => one('SELECT version FROM search_settings WHERE id = 1')?.version ?? 0;
const change = (fields, { who = 'admin', ver = version(), pageUser, origin } = {}) =>
  req(who, 'POST', '/admin/search', { version: String(ver), page_user: String(pageUser ?? P[who]?.id ?? 0), ...fields }, { origin });
const options = (typo, log, o) => change({ op: 'options', ...(typo ? { typo: 'on' } : {}), ...(log ? { log: 'on' } : {}) }, o);
const misses = () => q('SELECT * FROM search_misses ORDER BY query');
const flushed = () => sleep(150);
/** Every distinct word of a search only once in these: letters only, so none looks like a number. */
const letters = (n) => [...String(n)].map((c) => 'qwjxzvkpfy'[Number(c)]).join('');

try {
  if (process.env.ONLY !== 'timing') {
  section('the rules');
  check('edit distance: one letter missing, swapped, too far', editDistance('gardn', 'garden', 1) === 1 && editDistance('gadren', 'garden', 1) === 1 && editDistance('gxrdxn', 'garden', 1) === 2);
  check('edit distance: a long pair stops at the limit', editDistance('a'.repeat(40), 'b'.repeat(40), 2) === 3);
  check('a group: commas, doubles dropped', JSON.stringify(cleanGroup('Kids, children; KIDS, little ones').group) === '["kids","children","little ones"]');
  check('a group: too few, too many, too long are refused, never cut', !cleanGroup('kids').ok && !cleanGroup('a1,b1,c1,d1,e1,f1,g1,h1,i1,j1,k1').ok && !cleanGroup(`kids, ${'x'.repeat(41)}`).ok && !cleanGroup('kids, one two three four five').ok);
  const parts = segments(['little', 'ones', 'choir'], [['kids', 'little ones']]);
  check('a phrase is matched as a phrase', parts.length === 2 && parts[0].alternatives[0][0] === 'kids');
  check('the wider query holds only quoted words', expandedQuery(['little', 'ones', 'choir'], parts) === '(("little"* AND "ones"*) OR "kids" *) AND "choir"*', expandedQuery(['little', 'ones', 'choir'], parts));
  check('no group, no wider query', expandedQuery(['choir'], segments(['choir'], [])) === null && ftsQuery(['choir']) === '"choir"*');
  for (const [raw, kept] of [['supper for  toddlers!', 'supper for toddlers'], ['pat@example.org', null], ['call 515-555-0100', null], ['５１５５５５０１００', null], ['12345', null], ['since 2026', 'since 2026'],
    ['https://example.org/x', null], ['www example', null], ['example.org', null], ['one two three four five six seven', null], ['x'.repeat(61), null], ['abcdefghij '.repeat(6), null], ['...', null], ['a＠b', null], ['room 12 34 5', null]]) {
    check(`kept of ${JSON.stringify(raw.slice(0, 30))}: ${kept}`, missWords(raw) === kept, String(missWords(raw)));
  }
  check('crawlers are known', isCrawler('Mozilla/5.0 (compatible; Googlebot/2.1)') && isCrawler('SomeSpider/1') && !isCrawler('Mozilla/5.0 (Windows NT 10.0) Firefox/1') && !isCrawler(null));
  check('a story address in any form', slugFrom('https://site.example/stories/a-b/') === 'a-b' && slugFrom('/stories/a-b') === 'a-b' && slugFrom('a-b') === 'a-b' && slugFrom('../etc') === '');
  check('a damaged row is the defaults', JSON.stringify(readSearchSettings('nonsense')) === '{"typo":true,"log":false,"synonyms":[],"pins":[]}' && readSearchSettings('{"synonyms":[["a"],7,["ok","fine"]],"pins":[{"words":"a","slug":"../x"}]}').synonyms.length === 1);

  // ---------- upgrade ----------
  section('upgrade from the release before: the same results, the same order');
  const old = release(process.env.BASE_REF || '86b6f52');
  const oldMigrations = old ? path.join(old, 'src/lib/db/migrations') : null;
  db = openDatabase(dataDir);
  runMigrations(db, readMigrationsFromDir(oldMigrations ?? path.join(ROOT, 'src/lib/db/migrations')));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
  seed();
  let before;
  if (!old) console.log('SKIP  the earlier release is not in this checkout');
  else if (check('the earlier release starts', await start(old, OLD_PORT, dataDir), logs.slice(-5).join(''))) {
    check('its search is ready', await ready(OLD));
    before = await answers(OLD);
    await stop(OLD_PORT);
    check('(the earlier release knows nothing of the new table)', !one("SELECT 1 FROM sqlite_master WHERE name = 'search_settings'"));
  }
  if (!(await start(ROOT, PORT, dataDir))) throw new Error('the server did not start: ' + logs.join(''));
  check('search is ready', await ready());
  check('migration 072: tables there and empty, only the administrator is seeded', !!one("SELECT 1 FROM schema_migrations WHERE name = '072_reader_search.sql'") && version() === 0 && misses().length === 0
    && one("SELECT group_concat(role_id) r FROM role_permissions WHERE permission = 'search.manage'").r === 'admin');
  if (before) {
    const now = await answers();
    for (const key of Object.keys(before)) check(`as before: ${key}`, asBefore(now[key]) === asBefore(before[key]), `${asBefore(now[key])} | ${asBefore(before[key])}`);
  }
  person('admin', 'admin'); person('editor');
  run("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('custom-s', 'Synthetic search keeper', 0, 1, 1, 1)");
  run("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('custom-s', 'search.manage', 'all')");
  person('custom', 'editor', 'custom-s');

  // ---------- typing mistakes ----------
  section('typing mistakes');
  let r = await search('gardn');
  check('gardn finds garden and says so', r.ok && r.corrected?.from === 'gardn' && r.corrected?.to === 'garden' && slugs(r).includes('garden-story'), JSON.stringify(r).slice(0, 300));
  check('the corrected word is highlighted, and only mark is markup', r.results.some((h) => h.snippet.includes('<mark>')) && !r.results.some((h) => /<(?!\/?mark>)/.test(h.snippet)));
  r = await search('gardn', { exact: '1' });
  check('exact=1 searches the words as typed', r.ok && r.total === 0 && !r.corrected);
  r = await search('gadren beans');
  check('one wrong word of two, letters swapped', r.corrected?.to === 'garden beans' && slugs(r).join() === 'garden-story', JSON.stringify(r.corrected));
  r = await search('childrn chior');
  check('two wrong words', r.corrected?.to === 'children choir', JSON.stringify(r));
  r = await search('garden');
  check('a search that finds something is never "corrected"', !r.corrected && r.total >= 2);
  for (const [typed, hidden] of [['zepelin', 'zeppelin'], ['xylophon', 'xylophone'], ['zeppelin', 'zeppelin']]) {
    r = await search(typed);
    check(`${typed}: nothing suggests a draft or unpublished word`, r.total === 0 && !r.corrected && !r.pages && !(typed !== hidden && JSON.stringify(r).includes(hidden)), JSON.stringify(r));
  }
  r = await search('marimb a'.replace(' ', ''));
  check('a word of a live announcement is found', r.total === 1);
  r = await search('marinba');
  check('and suggested', r.corrected?.to === 'marimba', JSON.stringify(r));
  run('INSERT INTO feature_settings (id, config, version, updated_at) VALUES (1, \'{"off":["announcements"]}\', 1, 1)');
  await sleep(1200);
  r = await search('marinba');
  check('a type that is turned off is not suggested', r.total === 0 && !r.corrected, JSON.stringify(r));
  run('DELETE FROM feature_settings');
  await sleep(1200);
  r = await search('gardn', { section: 'kids' });
  check('a correction with nothing in the chosen section says nothing', r.ok && r.total === 0 && !r.corrected);
  r = await search('gardn', { section: 'youth' });
  check('the corrected search keeps the section', r.ok && slugs(r).join() === 'gardening-club' && !r.section, JSON.stringify(r));
  for (const hostile of ['a'.repeat(200), 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaa '.repeat(6), 'gardn" OR NEAR( *', 'é́́́́́́ ń̃aive', '庭園の手入れと子供たち', '<script>alert(1)</script>', 'qwerty asdfg zxcvb poiuy lkjhg mnbvc']) {
    r = await search(hostile);
    check(`hostile input is answered: ${JSON.stringify(hostile.slice(0, 20))}`, r && (r.ok || typeof r.error === 'string'), JSON.stringify(r));
  }
  story('walnut', 'Walnut harvest', 'Synthetic walnuts gathered.');
  check('a new story is indexed', await found('walnut', 'walnut'));
  r = await search('walnot');
  check('and its words can be suggested', r.corrected?.to === 'walnut', JSON.stringify(r));
  run("UPDATE stories SET status = 'unpublished', rev = rev + 1 WHERE slug = 'walnut'");
  r = await search('walnot');
  check('and not once it is unpublished', r.total === 0 && !r.corrected, JSON.stringify(r));

  // ---------- switches, words that mean the same, first result ----------
  section('who may change them, conflicts');
  check('anonymous is sent to sign in', (await get('/admin/search')).status === 302);
  check('an editor is refused the screen and a save', (await get('/admin/search', 'editor')).status === 403 && (await options(false, true, { who: 'editor' })).status === 403 && version() === 0);
  check('a custom role given search.manage may open it', (await get('/admin/search', 'custom')).status === 200);
  check('the menu has it only for them', (await get('/admin', 'admin')).text.includes('href="/admin/search"') && !(await get('/admin', 'editor')).text.includes('href="/admin/search"'));
  check('a post from another site is refused', (await options(false, false, { origin: 'https://elsewhere.example' })).status === 403 && version() === 0);
  check('a page of another person changes nothing', (await options(false, false, { pageUser: P.editor.id })).status === 409 && version() === 0);
  check('saving nothing new writes no row', (await options(true, false)).loc.startsWith('/admin/search?n=unchanged') && version() === 0);
  let s = await options(false, false);
  check('the switch saves (version 1)', s.status === 303 && version() === 1, `${s.status} ${s.text.slice(0, 200)}`);
  check('forgiving off: no correction', (await search('gardn')).total === 0);
  check('an old version is a conflict', (await options(true, false, { ver: 0 })).status === 409 && version() === 1);
  await options(true, false);

  section('words that mean the same');
  const exactKids = slugs(await search('kids'));
  s = await change({ op: 'syn-add', group: 'kids, children' });
  check('a group is saved', s.status === 303 && version() === 3, s.text.slice(0, 300));
  r = await search('kids');
  check('searching one finds the other, the typed word first', slugs(r)[0] === 'kids-day' && slugs(r).includes('children-choir') && exactKids.join() === 'kids-day' && !r.corrected, slugs(r).join());
  check('both words are highlighted', r.results.find((h) => h.slug === 'children-choir').snippet.includes('<mark>'));
  check('and the other way', slugs(await search('children')).join() === 'children-choir,kids-day');
  await change({ op: 'syn-add', group: 'supper, community meal' });
  check('a page holding only half of the phrase is not matched by it', !(await search('supper')).pages);
  r = await search('community meal');
  check('a phrase finds its group', slugs(r)[0] === 'supper' && slugs(r).includes('garden-supper'), slugs(r).join());
  await change({ op: 'syn-add', group: 'office, headquarters' });
  r = await search('headquarters');
  check('a page is found through a word that means the same', r.pages?.[0]?.slug === 'contact-us', JSON.stringify(r));
  check('a group of one is refused and nothing is saved', (await change({ op: 'syn-add', group: 'alone' })).status === 400 && JSON.parse(one('SELECT config FROM search_settings').config).synonyms.length === 3);
  check('eleven are refused', (await change({ op: 'syn-add', group: 'a1,b1,c1,d1,e1,f1,g1,h1,i1,j1,k1' })).status === 400);
  s = await change({ op: 'syn-remove', index: '2' });
  check('a group is removed', s.status === 303 && (await search('headquarters')).total === 0 && !(await search('headquarters')).pages);

  section('a story shown first');
  const gardenBefore = slugs(await search('garden'));
  s = await change({ op: 'pin-add', words: 'Garden!', story: `${BASE}/stories/supper/` });
  check('saved', s.status === 303, s.text.slice(0, 300));
  r = await search('garden');
  check('it comes first, even without the word, and the rest keep their order', slugs(r)[0] === 'supper' && slugs(r).slice(1).join() === gardenBefore.join(), slugs(r).join());
  check('only for exactly those words', slugs(await search('garden beans'))[0] === 'garden-story');
  check('after a correction too', slugs(await search('gardn'))[0] === 'supper');
  check('not in a section it is not in', !slugs(await search('garden', { section: 'youth' })).includes('supper'));
  check('the same words twice are refused', (await change({ op: 'pin-add', words: 'garden', story: 'kids-day' })).status === 400);
  for (const bad of ['secret-draft', 'taken-down', 'no-such', '../x']) check(`a story that is not on the site is refused: ${bad}`, (await change({ op: 'pin-add', words: 'other words', story: bad })).status === 400);
  run("UPDATE stories SET status = 'unpublished', rev = rev + 1 WHERE slug = 'supper'");
  r = await search('garden');
  check('while it is off the site it is silently left out', slugs(r).join() === gardenBefore.join(), slugs(r).join());
  check('the screen says it is not on the site', (await get('/admin/search', 'admin')).text.includes('a story that is not on the site now'));
  run("UPDATE stories SET status = 'live', rev = rev + 1 WHERE slug = 'supper'");
  check('and back when it returns', slugs(await search('garden'))[0] === 'supper');
  await change({ op: 'pin-remove', index: '0' });
  check('removed', slugs(await search('garden')).join() === gardenBefore.join());
  await change({ op: 'pin-add', words: 'Garden, garden choir!', story: 'supper' });
  check('a repeated word in the phrase does not stop it', slugs(await search('garden garden choir'))[0] === 'supper', slugs(await search('garden garden choir')).join());
  await change({ op: 'pin-remove', index: '0' });
  await change({ op: 'syn-add', group: 'chop chop, supper' });
  check('nor in a phrase that means the same', slugs(await search('chop chop')).includes('garden-supper'), slugs(await search('chop chop')).join());
  await change({ op: 'syn-remove', index: '2' });

  section('the section filter');
  run("INSERT INTO added_sections (key, data, position, created_at, retired_at, replaced_by, area_map) VALUES ('camps', ?, 9, 1, 2, 'youth', '{}')", JSON.stringify({ label: 'Camps', short: 'Camps', blurb: 'Synthetic camps.', submittable: false, areaRequired: false, areas: [] }));
  await sleep(1200);
  r = await search('gardening', { section: 'camps' });
  check('a retired section searches the one that took it over', r.ok && r.section === 'youth' && slugs(r).join() === 'gardening-club', JSON.stringify(r));
  r = await search('mural', { section: 'columns' });
  check('the old columns address searches Features', r.section === 'features' && slugs(r).join() === 'kids-day');
  check('a section that never was is refused', (await get('/api/search?q=garden&section=nope')).status === 400);

  // ---------- searches that found nothing ----------
  section('searches that found nothing');
  await search('quokka habitat');
  await flushed();
  check('off until it is turned on: nothing is kept', misses().length === 0);
  s = await options(true, true);
  check('turned on', s.status === 303, s.text.slice(0, 300));
  const screen = (await get('/admin/search', 'admin')).text;
  check('the screen says what is kept', screen.includes('Only the words searched for, how many times, and the first and last day are kept') && screen.includes('Nothing about who searched.'));
  await search('Quokka   Habitat!');
  await search('quokka habitat');
  for (const private_ of ['someone@example.org', '515 555 0100', 'https://example.org/private', 'example.org', 'one two three four five six seven', `${'abcdefgh '.repeat(8)}`]) await search(private_);
  await search('wombat burrows', {}, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' } });
  await search('numbat burrows', { section: 'kids' });
  await search('bilby burrows', { exact: '1' });
  await search('gardn'); // forgiven: the reader got results
  await search('garden');
  await flushed();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
  check('only the cleaned words, the count and two days', JSON.stringify(misses()) === JSON.stringify([{ query: 'quokka habitat', count: 2, first_day: today, last_day: today }]), JSON.stringify(misses()));
  check('the table holds no other column', q('PRAGMA table_info(search_misses)').map((c) => c.name).join() === 'query,count,first_day,last_day');
  const auditText = JSON.stringify(q('SELECT * FROM audit_log'));
  check('audit entries name fields only, never a word', q("SELECT 1 FROM audit_log WHERE action = 'search.update'").length >= 5 && !/quokka|kids|community meal|garden|supper"/i.test(auditText), auditText.slice(0, 600));
  const logText = logs.join('');
  check('the logs hold nothing that was searched', !/quokka|example\.org|555|wombat|numbat|bilby/i.test(logText), logText.slice(-600));
  check('the feeds hold nothing of it', !(await get('/stories.json')).text.includes('quokka') && !(await get('/rss.xml')).text.includes('quokka'));
  let page = (await get('/admin/search', 'admin')).text;
  check('the screen lists it with its count, a match link and a first result link', page.includes('quokka habitat') && page.includes('2 times') && page.includes('/admin/search?match=quokka%20habitat#search-words') && page.includes('/admin/search?first=quokka%20habitat#search-first'));
  check('the links fill in the forms', (await get('/admin/search?match=quokka%20habitat', 'admin')).text.includes('value="quokka habitat, "') && (await get('/admin/search?first=quokka%20habitat', 'admin')).text.includes('value="quokka habitat"'));
  const hostile = (await get('/admin/search?match=%22%3E%3Cimg%20src%3Dx%3E&q=%22%3E%3Cimg%20src%3Dy%3E', 'admin')).text;
  // Inside a quoted attribute a "<" is only text; what matters is that the quote can't be closed.
  check('a typed word in the address can’t leave its box', !/"><img src=[xy]/.test(hostile) && /value="(?:&quot;|&#34;)/.test(hostile), hostile.match(/.{60}img src=[xy].{20}/)?.[0]);
  page = (await get('/admin/search?q=quokkas', 'admin')).text;
  await flushed();
  check('Try it searches without keeping anything', page.includes('Nothing found.') && misses().length === 1);
  s = await change({ op: 'miss-remove', query: 'quokka habitat' }, { who: 'editor' });
  check('an editor cannot clear', s.status === 403 && misses().length === 1);
  s = await change({ op: 'miss-remove', query: 'quokka habitat' });
  check('one row is removed', s.status === 303 && misses().length === 0);
  await search('dingo den'); await search('echidna den'); await flushed();
  s = await change({ op: 'miss-clear' });
  check('removing all asks to be sure', s.status === 400 && misses().length === 2);
  s = await change({ op: 'miss-clear', sure: 'yes' });
  check('and removes all', s.status === 303 && misses().length === 0);
  check('the clearing is audited with a number', JSON.stringify(q("SELECT detail FROM audit_log WHERE action = 'search.misses_clear'")).includes('removed') && !JSON.stringify(q('SELECT * FROM audit_log')).includes('dingo'));
  const day = (ago) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(Date.now() - ago * 86_400_000));
  run('INSERT INTO search_misses VALUES (?, 9, ?, ?)', 'very old words', day(200), day(91));
  run('INSERT INTO search_misses VALUES (?, 1, ?, ?)', 'recent words', day(89), day(89));
  page = (await get('/admin/search', 'admin')).text;
  check('90 days and no longer', !page.includes('very old words') && page.includes('recent words') && misses().length === 1);
  run('DELETE FROM search_misses');
  // More at once than are looked into: the rest might have been corrected, so they are not misses.
  await sleep(1100); // the saved settings are read again
  let crowd = [];
  for (let i = 0; i < 20 && !crowd.some((d) => !d.corrected); i++) crowd = crowd.concat(await Promise.all(Array.from({ length: 60 }, () => search('gardn'))));
  await flushed();
  check('a mistake that was not looked into is not kept as found nothing', crowd.some((d) => !d.corrected) && crowd.some((d) => d.corrected) && !misses().some((m) => m.query === 'gardn'), JSON.stringify([crowd.filter((d) => d.corrected).length, misses()]));
  await options(false, true); // with forgiving off every one of these is certain
  run('INSERT INTO search_misses VALUES (?, 7, ?, ?)', 'asked often', day(10), day(10));
  for (let i = 0; i < 620; i += 40) {
    await Promise.all(Array.from({ length: 40 }, (_, k) => search(`flood${letters(i + k)}`)));
    await sleep(60);
  }
  await flushed();
  check('never more than 500 rows, and what many asked stays', one('SELECT COUNT(*) n FROM search_misses').n === 500 && !!one("SELECT 1 FROM search_misses WHERE query = 'asked often'"), String(one('SELECT COUNT(*) n FROM search_misses').n));
  run('DELETE FROM search_misses');
  await options(true, true);
  db.exec('BEGIN IMMEDIATE');
  let t = Date.now();
  r = await search('locked platypus');
  const locked = Date.now() - t;
  await sleep(200);
  check('a locked database neither slows nor fails a search', r.ok && locked < 2000, `${locked}ms ${JSON.stringify(r)}`);
  db.exec('ROLLBACK');
  for (let i = 0; i < 40 && !misses().length; i++) await sleep(100);
  check('and the words are written once it is free', misses()[0]?.query === 'locked platypus', JSON.stringify(misses()));
  await options(true, false);
  await search('after switching off'); await flushed();
  check('turned off: no more is kept', misses().length === 1);

  // ---------- browser ----------
  const playwright = findPlaywright();
  if (playwright) {
    section('in a browser');
    await options(true, false);
    const { chromium } = playwright;
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
    await change({ op: 'pin-add', words: 'potluck', story: 'supper' });
    await options(true, true);
    await search('toddler morning'); await flushed();
    const open = async (width, { who, js = true, scheme = 'light' } = {}) => {
      const context = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: js, reducedMotion: 'reduce', colorScheme: scheme });
      if (who) await context.addCookies([{ name: '__Host-imc_session', value: P[who].token, domain: 'localhost', path: '/', secure: true, httpOnly: true }]);
      return context;
    };
    const wide = (tab) => tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const small = (tab, selector) => tab.evaluate((sel) => [...document.querySelectorAll(sel)].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5).map((e) => e.outerHTML.slice(0, 80)), selector);
    for (const width of [360, 390, 1280]) {
      let context = await open(width), tab = await context.newPage();
      const errors = []; tab.on('pageerror', (e) => errors.push(e.message));
      await tab.goto(`${BASE}/search/`, { waitUntil: 'networkidle' });
      await tab.fill('#search-q', 'gardn');
      await tab.press('#search-q', 'Enter');
      await tab.waitForFunction(() => /Showing results/.test(document.getElementById('search-status').textContent));
      const status = await tab.locator('#search-status').textContent();
      check(`${width}: the live region says what was searched and how many`, /^Showing results for “garden” instead of “gardn”\. \d+ stories found for “garden” in all sections\./.test(status) && (await tab.locator('#search-status').getAttribute('aria-live')) === 'polite', status);
      check(`${width}: focus stays in the box`, await tab.evaluate(() => document.activeElement?.id === 'search-q'));
      check(`${width}: results and 44px targets, no sideways scroll`, (await tab.locator('.search-result').count()) >= 2 && (await small(tab, '.story-search button, .story-search input, .story-search select')).length === 0 && (await wide(tab)) <= 0, (await small(tab, '.story-search button, .story-search input, .story-search select')).join());
      if (SHOTS) await tab.screenshot({ path: path.join(SHOTS, `search-corrected-${width}.png`), fullPage: true });
      await tab.getByRole('button', { name: 'Search for “gardn” exactly' }).click();
      await tab.waitForFunction(() => /No stories matched “gardn”/.test(document.getElementById('search-status').textContent));
      check(`${width}: the exact search, in the address, with focus kept`, tab.url().includes('exact=1') && await tab.evaluate(() => document.activeElement?.id === 'search-q') && await tab.locator('#search-exact').isHidden(), tab.url());
      await tab.selectOption('#search-section', 'news');
      await tab.waitForFunction(() => /“gardn” in News/.test(document.getElementById('search-status').textContent) && !/Searching/.test(document.getElementById('search-status').textContent));
      check(`${width}: another section keeps the exact words`, tab.url().includes('exact=1') && /No stories matched/.test(await tab.locator('#search-status').textContent()));
      await tab.evaluate(() => { document.getElementById('search-section').value = ''; });
      await tab.goto(`${BASE}/search/?q=gardn&exact=1`, { waitUntil: 'networkidle' });
      await tab.reload({ waitUntil: 'networkidle' });
      check(`${width}: and it is still exact after a reload`, /No stories matched/.test(await tab.locator('#search-status').textContent()));
      await tab.goto(`${BASE}/search/?q=gardening&section=camps`, { waitUntil: 'networkidle' });
      await tab.waitForFunction(() => /found for/.test(document.getElementById('search-status').textContent));
      check(`${width}: a retired section's address chooses the one that took it over`, await tab.inputValue('#search-section') === 'youth' && /Youth/.test(await tab.locator('#search-status').textContent()));
      await tab.selectOption('#search-section', 'kids');
      await tab.waitForFunction(() => /No stories matched/.test(document.getElementById('search-status').textContent));
      check(`${width}: changing the section names it in the status`, /“gardening” in Kids/.test(await tab.locator('#search-status').textContent()) && tab.url().includes('section=kids'), await tab.locator('#search-status').textContent());
      await tab.goto(`${BASE}/search/?q=gardening&section=nope`, { waitUntil: 'networkidle' });
      await tab.waitForFunction(() => /found for/.test(document.getElementById('search-status').textContent));
      await tab.evaluate(() => document.dispatchEvent(new CustomEvent('imc:sections', { detail: [{ key: 'news', label: 'News', blurb: 'x' }] })));
      check(`${width}: a section that never was searches them all`, await tab.inputValue('#search-section') === '' && /all sections/.test(await tab.locator('#search-status').textContent()));
      check(`${width}: the filter is a labelled select`, await tab.getByLabel('In section').evaluate((e) => e.tagName) === 'SELECT');
      check(`${width}: no script errors`, errors.length === 0, errors.join());
      await context.close();

      context = await open(width, { who: 'admin' }); tab = await context.newPage();
      await tab.goto(`${BASE}/admin/search?q=gardn`, { waitUntil: 'networkidle' });
      check(`${width}: the screen fits, with 44px controls`, (await wide(tab)) <= 0 && (await small(tab, '.rs-card button, .rs-card a.cms-btn, .rs-card input:not([type=checkbox]), .rs-card .rs-check')).length === 0, `${await wide(tab)} ${(await small(tab, '.rs-card button, .rs-card a.cms-btn, .rs-card input:not([type=checkbox]), .rs-card .rs-check')).join()}`);
      if (SHOTS) await tab.screenshot({ path: path.join(SHOTS, `admin-search-${width}.png`), fullPage: true });
      await context.close();
    }
    let context = await open(390, { who: 'admin', js: false }), tab = await context.newPage();
    await tab.goto(`${BASE}/admin/search`);
    await tab.getByLabel('Words or short phrases, separated by commas').fill('choir, singers');
    await Promise.all([tab.waitForURL(/n=saved/), tab.press('input[name="group"]', 'Enter')]);
    check('no JavaScript and keyboard only: a group is added', slugs(await search('singers')).includes('children-choir'));
    await tab.getByLabel(/Forgive typing mistakes/).focus();
    await tab.keyboard.press('Space');
    await Promise.all([tab.waitForEvent('load'), tab.keyboard.press('Enter')]);
    check('no JavaScript: a switch saves', (await search('gardn')).total === 0);
    await tab.goto(`${BASE}/search/?q=garden`);
    check('the search page without JavaScript is as it was', await tab.locator('noscript, #search-results').count() > 0 && await tab.locator('#search-results li').count() === 0);
    await context.close();
    await options(true, true);
    if (SHOTS) {
      context = await open(390, { who: 'admin', scheme: 'dark' });
      run('UPDATE users SET new_dashboard = 1 WHERE id = ?', P.admin.id);
      tab = await context.newPage();
      await tab.goto(`${BASE}/admin/search`, { waitUntil: 'networkidle' });
      await tab.screenshot({ path: path.join(SHOTS, 'admin-search-dark-390.png'), fullPage: true });
      run('UPDATE users SET new_dashboard = 0 WHERE id = ?', P.admin.id);
      await context.close();
    }
    await browser.close(); browser = undefined;
  }

  // ---------- an older release on the newer database ----------
  if (old) {
    section('the release before on the newer database');
    await stop(PORT);
    check('it starts', await start(old, OLD_PORT, dataDir));
    check('it searches', await ready(OLD) && slugs(await search('garden', {}, { base: OLD })).includes('garden-story'));
    check('its dashboard and roles open', (await get('/admin', 'admin', { base: OLD })).status === 200 && (await get('/admin/roles', 'admin', { base: OLD })).status === 200);
    check('and it leaves the rows alone', version() > 0 && !!one('SELECT 1 FROM search_misses'));
    await stop(OLD_PORT);
  }
  await stop(PORT);
  db.close(); db = undefined;
  }

  // ---------- 5,000 stories ----------
  section('5,000 stories: the server is never held long');
  db = openDatabase(bigDir);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
  // About 60,000 distinct made-up words, many of them alike.
  const syllables = ['ba', 'ce', 'di', 'fo', 'gu', 'la', 'me', 'ni', 'po', 'ru', 'sa', 'te', 'vi', 'zo', 'an', 'er'];
  let seedN = 7;
  const random = (n) => { seedN = (seedN * 48271) % 2147483647; return seedN % n; };
  const vocab = Array.from({ length: 60_000 }, () => Array.from({ length: 2 + random(4) }, () => syllables[random(16)]).join(''));
  db.exec('BEGIN');
  for (let i = 0; i < 5000; i++) story(`big-${i}`, `Synthetic story ${vocab[random(60_000)]}`, Array.from({ length: 250 }, () => vocab[random(random(2) ? 2000 : 60_000)]).join(' '), { updated: 1000 + i });
  db.exec('COMMIT');
  run('INSERT INTO search_settings (id, config, version, updated_at) VALUES (1, ?, 1, 1)', JSON.stringify({ typo: true, log: true, synonyms: Array.from({ length: 100 }, (_, i) => vocab.slice(i * 10, i * 10 + 10)), pins: [] }));
  const meter = path.join(scratch, 'meter.cjs'), report = path.join(scratch, 'held.txt');
  fs.writeFileSync(meter, `const fs = require('node:fs'); let last = performance.now(), max = 0;
process.on('SIGHUP', () => { require('node:v8').setFlagsFromString('--expose-gc'); const gc = require('node:vm').runInNewContext('gc'); gc(); gc(); fs.writeFileSync(${JSON.stringify(report)}, String(process.memoryUsage().heapUsed)); });
setInterval(() => { const n = performance.now(); max = Math.max(max, n - last - 2); last = n; }, 2).unref();
process.on('SIGUSR2', () => { fs.writeFileSync(${JSON.stringify(report)}, String(max)); max = 0; });`);
  await start(ROOT, PORT, bigDir, { NODE_OPTIONS: `--require ${meter}` });
  check('the 5,000 are indexed', await ready());
  await sleep(2000);
  const held = async () => { fs.rmSync(report, { force: true }); servers.get(PORT).kill('SIGUSR2'); for (let i = 0; i < 100 && !fs.existsSync(report); i++) await sleep(20); await sleep(20); return Number(fs.readFileSync(report, 'utf8')); };
  const timed = async (label, query, limit = 50) => {
    await held();
    const started = performance.now();
    const d = await search(query);
    const took = performance.now() - started;
    await sleep(30);
    const most = await held();
    info(`${label}: answered in ${took.toFixed(0)}ms, the server held for at most ${most.toFixed(0)}ms (${d.total} results${d.corrected ? `, corrected to ${d.corrected.to}` : ''})`);
    check(`${label}: held under ${limit}ms`, most < limit, `${most}ms`);
    return d;
  };
  const known = vocab[5];
  const typo = (w) => `${w.slice(0, 2)}${w.slice(3)}`;
  await timed('the first mistake (the word list is built)', `${known}qx`);
  await timed('a mistake in a long word', `${known}x`);
  await timed('four mistakes', [vocab[11], vocab[12], vocab[13], vocab[14]].map((w) => `${w}q`).join(' '));
  await timed('eight long words', Array.from({ length: 8 }, (_, i) => 'cedifoguceditfogucedif' + 'abcdefgh'[i]).join(' '));
  await timed('repeated letters', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa baaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  await timed('combining marks', 'bà́̂̃cédífó gǘlá̂mé');
  await timed('another script', 'синтетический сад 庭園の手入れと子供たち');
  await timed('a short near-word', typo(vocab[21]) || 'bacx');

  section('long words do not keep whole stories in memory');
  const longDir = path.join(scratch, 'long');
  fs.mkdirSync(longDir, { recursive: true });
  db = openDatabase(longDir);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
  const filler = 'the lantern supper was held in a made up town by the river again '.repeat(300);
  db.exec('BEGIN');
  for (let i = 0; i < 1500; i++) story(`long-${i}`, `Synthetic story ${i}`, `${filler} congregational${letters(i)}word`, { updated: 1000 + i });
  db.exec('COMMIT');
  await start(ROOT, PORT, longDir, { NODE_OPTIONS: `--require ${meter}` });
  check('they are indexed', await ready());
  await sleep(1000);
  const heap = async () => { fs.rmSync(report, { force: true }); servers.get(PORT).kill('SIGHUP'); for (let i = 0; i < 200 && !fs.existsSync(report); i++) await sleep(20); await sleep(30); return Number(fs.readFileSync(report, 'utf8')) / 1e6; };
  const empty = await heap();
  const mended = await search('lantrn');
  const grown = await heap() - empty;
  check('the list of words is small beside the 29 MB of stories', mended.corrected?.to === 'lantern' && grown < 10, `${grown.toFixed(1)} MB more, ${JSON.stringify(mended.corrected)}`);

  section('');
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
