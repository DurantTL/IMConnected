#!/usr/bin/env node
// Issue #182: "someone else has this draft open", and who saved last after a version conflict. (1) the pure rules with an
// injected clock and the production intervals, (2) the heartbeat against the BUILT server with real requests: roles, hidden
// drafts, privacy, no database write or log line, (3) the idle and absolute session limits are not extended, (4) the "not
// saved" answer for every kind of last change, (5) real browser sessions: appearing, clearing, tabs, leaving, hidden tabs,
// signed out and back in, conflicts, copying, announcements, no layout push, no JavaScript, axe, 390 and 1280px, and
// (6) the same with the production intervals and no test settings (about two minutes).
// Throwaway DATA_DIR, synthetic data only, no network.
//   npm run build
//   node scripts/test-editing-presence.mjs        # from the repo root; PORT (default 4651, and PORT + 1)
// SHOTS=<folder> saves screenshots. PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1, AXE_JS as in the other tests.
// SKIP_SLOW=1 leaves out part (6).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { createPresence, presenceTiming, PRESENCE_BEAT_MS, PRESENCE_TTL_MS, PRESENCE_MAX_ENTRIES } from '../src/lib/presence.ts';
import { presenceSentence } from '../src/scripts/editor-presence.ts';
import { hashPassword } from '../src/lib/auth/password.ts';
import { centralTime } from '../src/lib/central-time.ts';
import { findPlaywright } from './test-browser.mjs';

// The background matching of older photos writes app_state a few seconds after a start; this suite compares whole tables.
process.env.PHOTO_TWINS_DELAY_MS ||= '3600000';

const ROOT = process.cwd();
// The idle limit, read from the session code (which opens the database when imported).
const IDLE_MS = 12 * 60 * 60 * 1000;
if (!fs.readFileSync(path.join(ROOT, 'src/lib/auth/session.ts'), 'utf8').includes('export const IDLE_MS = 12 * 60 * 60 * 1000;')) throw new Error('IDLE_MS changed: update this test.');
const PORT = Number(process.env.PORT || 4651);
const SHOTS = process.env.SHOTS || '';
const AGENT = 'made-up-agent-token-' + 'p'.repeat(24);
const PUBLISH = 'made-up-publish-token-' + 'p'.repeat(24);
const FAST = { PRESENCE_BEAT_MS: '600', PRESENCE_TTL_MS: '7000', SCHEDULE_CHECK_MS: '300', SCHEDULE_START_DELAY_MS: '0' };
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-presence-'));
let BASE = `http://localhost:${PORT}`;
let fails = 0, passes = 0, server, db, browser, output = '';
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { try { if (await fn()) return true; } catch { /* page moving */ } await sleep(100); } return false; }
const sha = (v) => createHash('sha256').update(v).digest('hex');
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const BODY = 'Synthetic body text for a presence test. It is long enough to pass the completeness checks and says nothing about any real person, church or event. It only exists for this test.';
const PEOPLE = {};

function addSession(userId, { mfa = 1 } = {}) {
  const token = randomBytes(32).toString('base64url'), now = Date.now();
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, ?, ?)', sha(token), userId, now, now, now + 6 * 86400000, mfa, now);
  return token;
}
function person(key, name, role = 'editor', access = 'full', sections = []) {
  const now = Date.now();
  const id = Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)", `${key}@synthetic.invalid`, name, role, access, now, now, now).lastInsertRowid);
  for (const s of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, s);
  PEOPLE[key] = { id, name, token: addSession(id) };
}
function setup() {
  db = openDatabase(scratch);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  person('ana', 'Synthetic Ana');
  person('ben', 'Synthetic Ben');
  person('cal', 'Synthetic Cal', 'admin');
  person('dee', 'Synthetic Dee');
  person('writer', 'Synthetic Willa', 'editor', 'contributor');
  person('other', 'Synthetic Otto', 'editor', 'contributor');
  person('youth', 'Synthetic Yuri', 'editor', 'section', ['youth']);
  person('mailname', 'mailname-7@synthetic.invalid');
  person('gone', 'Synthetic Gone');
  run("INSERT INTO app_state(key, value, updated_at) VALUES ('git_adopted_at', ?, ?)", String(Date.now()), Date.now());
}
async function start(port, extra = {}) {
  BASE = `http://localhost:${port}`;
  output = '';
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PRESENCE_BEAT_MS: '', PRESENCE_TTL_MS: '', HOST: '127.0.0.1', PORT: String(port), DATA_DIR: scratch, SITE_URL: BASE, TRUST_PROXY: 'true', AUTH_SECRET: 'synthetic-presence-auth-' + 's'.repeat(40), AGENT_API_TOKEN: AGENT, PUBLISH_TOKEN: PUBLISH, RESEND_API_KEY: '', TURNSTILE_SECRET_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', NO_PROXY: 'localhost,127.0.0.1', NODE_OPTIONS: '--require ' + path.join(ROOT, 'scripts/test-dns-preload.cjs'), ...extra },
  });
  server.stdout.on('data', (d) => (output += d));
  server.stderr.on('data', (d) => (output += d));
  check('built server starts', await until(async () => { await fetch(BASE + '/admin/login'); return true; }));
  db.exec('PRAGMA busy_timeout = 5000');
}
async function stop() {
  if (!server) return;
  const done = new Promise((r) => server.once('exit', r));
  server.kill();
  await done;
  server = null;
}
async function req(who, method, url, fields, headers = {}) {
  const h = { ...headers };
  if (who) h.Cookie = `__Host-imc_session=${typeof who === 'string' && PEOPLE[who] ? PEOPLE[who].token : who}`;
  if (method !== 'GET' && h.Origin === undefined) h.Origin = BASE;
  if (h.Origin === null) delete h.Origin;
  let body;
  if (fields instanceof FormData) body = fields;
  else if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* a page */ }
  return { status: res.status, loc: res.headers.get('location') ?? '', text, data, cookies: res.headers.getSetCookie() };
}
let tabSeq = 0;
const beat = (who, id, extra = {}, headers) => req(who, 'POST', `/api/admin/drafts/${id}/presence`, { tab: `tabof${String(who).replace(/[^a-z0-9]/g, '').slice(0, 20)}xxxx`, n: String(++tabSeq), ...extra }, headers);
const row = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const ver = (id) => String(row(id).updated_at);
const fieldsOf = (id, over = {}) => { const d = row(id); return { version: ver(id), title: d.title, dek: d.dek, section: d.section, area: d.area, author: d.author, date: d.date, body: d.body, ...over }; };
const save = (who, id, over = {}) => req(who, 'POST', `/api/admin/drafts/${id}/save`, fieldsOf(id, over), { Accept: 'application/json' });
const act = (who, id, action, fields = {}, headers) => req(who, 'POST', `/api/admin/drafts/${id}/${action}`, { version: ver(id), ...fields }, headers);
async function newDraft(who, over = {}) {
  const r = await req(who, 'POST', '/api/admin/drafts/new', { kind: 'story' });
  const id = Number(/drafts\/(\d+)/.exec(r.loc)[1]);
  await save(who, id, { title: `Synthetic presence story ${id}`, section: 'news', area: 'conference', author: 'Synthetic Author', body: BODY, ...over });
  return id;
}
/** Everything the server could have written. */
const everything = () => JSON.stringify(q("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%fts%' ORDER BY name").map(({ name }) => [name, q(`SELECT * FROM "${name}"`)]));

// ================= (1) pure =================
function pure() {
  check('production values: a heartbeat every 20 seconds, a silent tab is gone after 65', PRESENCE_BEAT_MS === 20000 && PRESENCE_TTL_MS === 65000 && JSON.stringify(presenceTiming({})) === '{"beat":20000,"ttl":65000}');
  const slowest = PRESENCE_BEAT_MS * 1.1;
  check('a newcomer is shown within 30 seconds (the slowest jittered heartbeat)', slowest < 30000, String(slowest));
  check('someone who left without a goodbye is cleared within 90 seconds', PRESENCE_TTL_MS + slowest < 90000, String(PRESENCE_TTL_MS + slowest));
  check('a missed heartbeat does not drop anyone', PRESENCE_TTL_MS > slowest * 2);
  check('the test settings are read, and nonsense is ignored', presenceTiming({ PRESENCE_BEAT_MS: '600', PRESENCE_TTL_MS: '9000' }).beat === 600 && presenceTiming({ PRESENCE_BEAT_MS: '1', PRESENCE_TTL_MS: 'soon' }).beat === 20000 && presenceTiming({ PRESENCE_TTL_MS: '-5' }).ttl === 65000);

  const p = createPresence({ ttl: 65000 });
  p.beat(1, 10, 'a', 1, 0);
  p.beat(1, 11, 'b', 1, 1000);
  check('each sees the other, not themselves', p.others(1, 10, 2000).join() === '11' && p.others(1, 11, 2000).join() === '10');
  check('another draft is another room', p.others(2, 10, 2000).length === 0);
  p.beat(1, 10, 'a2', 1, 2000);
  check('two tabs are one person', p.others(1, 11, 3000).join() === '10' && p.others(1, 10, 3000).join() === '11');
  p.leave(1, 10, 'a', 2, 3000);
  check('closing one of two tabs keeps the person', p.others(1, 11, 3500).join() === '10');
  p.leave(1, 10, 'a2', 2, 4000);
  check('closing the last tab removes them at once', p.others(1, 11, 4000).length === 0);
  p.beat(1, 10, 'a', 1, 4100);
  check('a heartbeat that was overtaken by the goodbye changes nothing', p.others(1, 11, 4200).length === 0);
  p.beat(1, 10, 'a', 3, 4300);
  check('the same tab coming back (back/forward cache) is listed again', p.others(1, 11, 4400).join() === '10');
  check('silent for just under the limit: still there', p.others(1, 11, 4300 + 64999).join() === '10');
  check('silent for the limit: gone', p.others(1, 11, 4300 + 65000).length === 0);
  p.beat(1, 10, 'z', 1, 100000); p.beat(1, 11, 'z', 1, 100001); p.beat(1, 12, 'z', 1, 100002);
  p.beat(1, 10, 'z', 2, 100003);
  check('people are listed in the order they arrived, whatever the heartbeats do', p.others(1, 99, 100004).join() === '10,11,12');
  p.forget(1, 11);
  check('someone who lost access is forgotten', p.others(1, 99, 100005).join() === '10,12');

  const capped = createPresence({ ttl: 65000 });
  for (let i = 0; i < PRESENCE_MAX_ENTRIES + 500; i++) capped.beat(i, i, 'tab', 1, i);
  check('memory is bounded across drafts and people', capped.size() === PRESENCE_MAX_ENTRIES, String(capped.size()));
  const one_ = createPresence({ ttl: 65000 });
  one_.beat(1, 2, 'keep', 1, 0);
  for (let i = 0; i < 5000; i++) one_.beat(i, 1, `t${i}`, 1, 1);
  check('one account cannot fill the list and push others out', one_.size() === 21 && one_.others(1, 9, 2).includes(2), String(one_.size()));
  one_.beat(5, 3, 'x', 1, 200000);
  check('old entries are swept', one_.size() === 1);

  const e = (name, editing = true) => ({ name, editing });
  check('wording: one', presenceSentence([e('Ana')]) === 'Ana is also editing this');
  check('wording: two', presenceSentence([e('Ana'), e('Ben')]) === 'Ana and Ben are also editing this');
  check('wording: three or more', presenceSentence([e('Ana'), e('Ben'), e('Cal')]) === 'Ana and 2 others are also editing this' && presenceSentence([e('Ana'), e('Ben'), e('Cal'), e('Dee')]) === 'Ana and 3 others are also editing this');
  check('wording: someone who can only read is not said to be editing', presenceSentence([e('Willa', false)]) === 'Willa also has this open' && presenceSentence([e('Ana'), e('Willa', false)]) === 'Ana is also editing this. Willa also has it open');
  check('wording: nobody', presenceSentence([]) === '');
  const at = (iso) => centralTime(Date.parse(iso));
  check('a January time is Central Standard Time (UTC-6), not UTC', at('2027-01-15T18:30:00Z') === 'Jan 15, 2027, 12:30 PM Central Time', at('2027-01-15T18:30:00Z'));
  check('a July time is Central Daylight Time (UTC-5)', at('2027-07-15T18:30:00Z') === 'Jul 15, 2027, 1:30 PM Central Time', at('2027-07-15T18:30:00Z'));
  check('the hour that happens twice in November says which', at('2027-11-07T06:30:00Z') === 'Nov 7, 2027, 1:30 AM Central Time (CDT)' && at('2027-11-07T07:30:00Z') === 'Nov 7, 2027, 1:30 AM Central Time (CST)', `${at('2027-11-07T06:30:00Z')} / ${at('2027-11-07T07:30:00Z')}`);
  check('the hours on either side of it do not', at('2027-11-07T05:30:00Z') === 'Nov 7, 2027, 12:30 AM Central Time' && at('2027-11-07T08:30:00Z') === 'Nov 7, 2027, 2:30 AM Central Time');
  section('pure');
}

// ================= (2) the heartbeat =================
async function heartbeat() {
  const d = await newDraft('writer', { title: 'Synthetic shared story' });
  const hidden = await newDraft('ana', { title: 'Synthetic SECRET story' });
  let r = await beat('writer', d);
  check('a heartbeat answers who else is there: nobody', r.status === 200 && r.data.ok && r.data.others.length === 0, r.text);
  r = await beat('ana', d);
  check('a Contributor is named to the editor, by name only', r.status === 200 && r.data.others.length === 1 && r.data.others[0].name === 'Synthetic Willa' && r.data.others[0].editing === true && JSON.stringify(Object.keys(r.data.others[0])) === '["name","editing"]', r.text);
  r = await beat('writer', d);
  check('a Contributor sees the editor by name (as "Last saved by" already does), never an email address', r.data.others[0].name === 'Synthetic Ana' && !r.text.includes('@'), r.text);
  await beat('mailname', d);
  r = await beat('writer', d);
  check('a name that is really an email address is not shown', !r.text.includes('@') && r.data.others.some((o) => o.name === 'Another editor'), r.text);
  r = await req('ana', 'GET', `/admin/drafts/${d}`);
  check('the page gives the heartbeat its address and the test interval', r.text.includes(`data-presence="/api/admin/drafts/${d}/presence"`) && r.text.includes('data-beat="600"'));

  // Hidden drafts.
  const before = everything();
  const hid = await beat('writer', hidden), missing = await beat('writer', 99999999), outsider = await beat('youth', hidden), bad = await beat('other', d);
  check('a hidden draft answers exactly like a missing one', hid.status === 404 && missing.status === 404 && hid.text === missing.text && outsider.status === 404 && outsider.text === missing.text && bad.text === missing.text, `${hid.status} ${hid.text}`);
  r = await beat('ana', hidden);
  check('...and they were never listed on it', r.status === 200 && r.data.others.length === 0, r.text);
  r = await beat(null, d);
  check('no session: 401 and nothing about anyone', r.status === 401 && !r.text.includes('Synthetic'), r.text);
  const half = addSession(PEOPLE.ben.id, { mfa: 0 });
  r = await req(half, 'POST', `/api/admin/drafts/${d}/presence`, { tab: 'halfsignedin1', n: '1' });
  check('before two-step sign-in: 403 marked as such', r.status === 403 && r.data.reason === 'mfa' && !r.text.includes('Synthetic '), r.text);
  run('DELETE FROM sessions WHERE id = ?', sha(half));
  r = await beat('ben', d, {}, { Origin: 'https://evil.invalid' });
  const noOrigin = await beat('ben', d, {}, { Origin: null });
  check('another site, or no Origin, is refused', r.status === 403 && noOrigin.status === 403, `${r.status} ${noOrigin.status}`);
  r = await beat('ana', d);
  check('...and the refused person is not listed', !r.text.includes('Synthetic Ben'));
  for (const fields of [{ tab: 'x', n: '1' }, { tab: 'abcdefghij', n: 'x' }, { tab: '<script>abcdef', n: '1' }, { n: '1' }, { tab: 'a'.repeat(5000), n: '1' }]) {
    r = await req('ben', 'POST', `/api/admin/drafts/${d}/presence`, fields);
    check(`a malformed heartbeat is refused (${JSON.stringify(fields).slice(0, 40)})`, r.status === 400, `${r.status}`);
  }
  check('a GET is not a heartbeat', (await req('ben', 'GET', `/api/admin/drafts/${d}/presence`)).status === 404);

  // Goodbye, lost access, disabled.
  await beat('ben', d);
  r = await beat('ben', d, { leave: '1' });
  check('a goodbye answers 204', r.status === 204 && r.text === '', `${r.status}`);
  r = await beat('ana', d);
  check('...and removes them', !r.text.includes('Synthetic Ben'), r.text);
  await beat('youth', d);
  r = await beat('ana', d);
  check('a section editor outside their section is not listed on it', !r.text.includes('Synthetic Yuri'));
  const yd = await newDraft('ana', { section: 'youth', area: 'youth' });
  await beat('youth', yd);
  check('...but is on their own section', (await beat('ana', yd)).text.includes('Synthetic Yuri'));
  await save('ana', yd, { section: 'news', area: 'conference' });
  r = await beat('ana', yd);
  check('a person who loses access disappears', !r.text.includes('Synthetic Yuri'), r.text);
  r = await beat('youth', yd);
  check('...and learns nothing more', r.status === 404 && !r.text.includes('Synthetic'), r.text);
  await beat('gone', d);
  check('(listed while active)', (await beat('ana', d)).text.includes('Synthetic Gone'));
  run("UPDATE users SET status = 'disabled' WHERE id = ?", PEOPLE.gone.id);
  check('a disabled person is no longer named', !(await beat('ana', d)).text.includes('Synthetic Gone'));
  r = await beat('gone', d);
  check('...and their own heartbeat is 401', r.status === 401);
  run("UPDATE users SET status = 'active' WHERE id = ?", PEOPLE.gone.id);

  // Nothing is written.
  const quiet = output.length, snapshot = everything();
  const t0 = Date.now();
  for (let i = 0; i < 30; i++) for (const who of ['ana', 'ben', 'writer']) await beat(who, d);
  const each = (Date.now() - t0) / 90;
  check('90 heartbeats change nothing in any table: no version, revision, audit entry or session write', everything() === snapshot);
  check('...and log nothing', output.length === quiet, output.slice(quiet, quiet + 300));
  check('(the earlier refusals wrote nothing either)', before !== '' && q('SELECT COUNT(*) n FROM audit_log WHERE action LIKE \'%presence%\'')[0].n === 0);

  // Cost with 20 people on one draft.
  const crowd = [];
  for (let i = 0; i < 20; i++) { person(`crowd${i}`, `Synthetic Crowd ${i}`); crowd.push(`crowd${i}`); }
  const cd = await newDraft('ana');
  for (const who of crowd) await beat(who, cd);
  const t1 = Date.now();
  let last;
  for (const who of crowd) last = await beat(who, cd);
  const ms = (Date.now() - t1) / 20;
  console.log(`   cost: ${each.toFixed(1)} ms a heartbeat with 3 people; ${ms.toFixed(1)} ms and ${last.text.length} bytes of answer with 20 people on one draft (one request a second in all at the production interval)`);
  check('20 people: all 19 others are listed, in a small answer', last.data.others.length === 19 && last.text.length < 2000, String(last.text.length));
  section('heartbeat');
}

// ================= (3) the session limits =================
async function sessions() {
  const d = await newDraft('ana');
  const seen = (token) => one('SELECT last_seen_at l FROM sessions WHERE id = ?', sha(token))?.l;
  // Control: an ordinary request does slide the idle window.
  const token = addSession(PEOPLE.ben.id);
  const old = Date.now() - 3600_000;
  run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', old, sha(token));
  await req(token, 'GET', `/admin/drafts/${d}`);
  check('(control) opening the editor counts as activity', seen(token) > old);
  // The heartbeat does not. The session has 4 seconds of idle time left.
  run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', Date.now() - IDLE_MS + 4000, sha(token));
  const was = seen(token), end = Date.now() + 9000;
  const statuses = [];
  while (Date.now() < end) {
    const r = await req(token, 'POST', `/api/admin/drafts/${d}/presence`, { tab: 'idletab000001', n: String(++tabSeq) });
    statuses.push(r.status);
    if (r.status === 200 && seen(token) !== was) statuses.push('TOUCHED');
    if (r.status !== 200) { check('the 401 leaves the session cookie alone (another tab may have just signed in)', !r.cookies.some((c) => c.startsWith('__Host-imc_session=')), r.cookies.join()); break; }
    await sleep(300);
  }
  check('heartbeats do not keep an idle session alive: it ends on time', statuses[0] === 200 && statuses.at(-1) === 401 && !statuses.includes('TOUCHED'), statuses.join());
  check('...and it stays ended', (await req(token, 'GET', `/admin/drafts/${d}`)).status === 302);
  // The absolute limit too.
  const abs = addSession(PEOPLE.ben.id);
  run('UPDATE sessions SET expires_at = ? WHERE id = ?', Date.now() + 2000, sha(abs));
  const a = await req(abs, 'POST', `/api/admin/drafts/${d}/presence`, { tab: 'abstab0000001', n: '1' });
  await sleep(2300);
  const b = await req(abs, 'POST', `/api/admin/drafts/${d}/presence`, { tab: 'abstab0000001', n: '2' });
  check('the absolute limit ends the heartbeat too', a.status === 200 && b.status === 401, `${a.status} ${b.status}`);
  section('session limits');
}

// ================= (4) conflicts =================
const CENTRAL = /[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s[AP]M Central Time\./;
/** Ana loaded the draft at `version`; then something else happened; now Ana saves. */
async function stale(d, change, who = 'ana') {
  const fields = fieldsOf(d, { title: 'Synthetic words that must not be lost' });
  await change();
  return req(who, 'POST', `/api/admin/drafts/${d}/save`, fields, { Accept: 'application/json' });
}
async function conflicts() {
  const expect = async (label, by, did, change, { status = 409, d, who } = {}) => {
    const id = d ?? (await newDraft('ana'));
    const r = await stale(id, () => change(id), who);
    const said = r.data?.lastChange ?? '';
    check(`not saved after ${label}: "${by} ${did}"`, r.status === status && said.startsWith(`${by} ${did} on `) && CENTRAL.test(said) && !said.includes('@'), `${r.status} ${r.text.slice(0, 200)}`);
    check(`...and nothing of the stale save was written (${label})`, row(id).title !== 'Synthetic words that must not be lost');
    return r;
  };
  await expect('another person’s save', 'Synthetic Ben', 'saved this', (d) => save('ben', d, { title: 'Synthetic newer title' }));
  {
    const d = await newDraft('ana');
    const mine = await stale(d, () => save('ana', d, { title: 'Synthetic my other tab' }));
    check('their own save: it may be another tab or a lost answer', mine.status === 409 && mine.data.lastChange === 'You saved this in another tab, or your last save did go through. Open the latest version to check.', mine.text.slice(0, 200));
  }
  PEOPLE.gone.token = addSession(PEOPLE.gone.id); // the refused heartbeat above ended the old one
  await expect('a person since disabled', 'Synthetic Gone', 'saved this', async (d) => { await save('gone', d, { title: 'Synthetic from a leaver' }); run("UPDATE users SET status = 'disabled' WHERE id = ?", PEOPLE.gone.id); });
  await expect('a person whose name is an email address', 'Another editor', 'saved this', (d) => save('mailname', d, { title: 'Synthetic unnamed' }));
  await expect('a bulk edit', 'Synthetic Ben', 'saved this', async (d) => {
    const r = await req('ben', 'POST', '/admin/bulk', { action: 'edit', step: 'run', tick_featured: '1', e_featured: 'on', id: String(d), [`v_${d}`]: ver(d) });
    check('(the bulk edit ran)', r.status === 200 && row(d).featured === 1, `${r.status}`);
  });
  const youthDraft = await newDraft('writer', { title: 'Synthetic reviewed story' });
  await expect('a submit for review', 'Synthetic Willa', 'sent this for review', (d) => act('writer', d, 'submit'), { d: youthDraft });
  await expect('an approval', 'Synthetic Ben', 'approved this', (d) => act('ben', d, 'approve'), { d: youthDraft });
  await expect('a withdrawal', 'Synthetic Willa', 'took this back from review', (d) => act('writer', d, 'withdraw'), { d: youthDraft });
  await act('writer', youthDraft, 'submit');
  await expect('a request for changes', 'Synthetic Ben', 'asked for changes to this', (d) => act('ben', d, 'changes', { review_note: 'Synthetic note' }), { d: youthDraft });
  await expect('scheduling', 'Synthetic Ben', 'set a time to publish this', (d) => act('ben', d, 'schedule', { publish_at: '2027-05-01T09:00' }));
  const sched = await newDraft('ana');
  await act('ana', sched, 'schedule', { publish_at: '2027-05-01T09:00' });
  await expect('removing the schedule', 'Synthetic Ben', 'removed the publish time from this', (d) => act('ben', d, 'unschedule'), { d: sched });
  await expect('a photo upload', 'Synthetic Ben', 'saved this', (d) => {
    const f = new FormData();
    f.set('version', ver(d)); f.set('op', 'upload');
    f.set('photos', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')], { type: 'image/png' }), 'x.png');
    return req('ben', 'POST', `/api/admin/drafts/${d}/photos`, f);
  });

  // Published, rejected, taken off the site: the draft is closed or back, and the words are kept the same way.
  let r = await expect('a publish', 'Synthetic Ben', 'published this', (d) => act('ben', d, 'publish'), { status: 423 });
  check('...marked closed, so the editor shows the banner', r.data.closed === true, r.text);
  await expect('a rejection', 'Synthetic Ben', 'rejected this', (d) => act('ben', d, 'reject', { note: 'Synthetic' }), { status: 423 });
  const off = await newDraft('ana');
  await expect('unpublishing', 'Synthetic Ben', 'took this off the site', async (d) => {
    await act('ben', d, 'publish');
    await req('ben', 'POST', '/api/admin/stories/unpublish', { slug: row(d).slug });
    check('(it is back off the site)', row(d).status === 'in_review');
  }, { d: off });
  const timed = await newDraft('ana');
  await expect('a scheduled publish', 'A scheduled publish', 'set by Synthetic Ben went out', async (d) => {
    await act('ben', d, 'schedule', { publish_at: '2027-05-01T09:00' });
    run('UPDATE drafts SET publish_at = ? WHERE id = ?', Date.now() - 1000, d);
    check('(the scheduler published it)', await until(() => row(d).status === 'published'));
  }, { d: timed, status: 423 });
  const studio = await newDraft('ana', { title: 'Synthetic studio story', date: '2026-10-05' });
  await expect('IMConnected Studio', 'IMConnected Studio', 'published this', async (d) => {
    await act('ben', d, 'publish');
    const res = await fetch(BASE + '/api/publish', { method: 'POST', headers: { Authorization: `Bearer ${PUBLISH}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ newsletter: { name: 'Synthetic', issueDate: '2026-10-05' }, stories: [{ ref: 'a', title: 'Synthetic studio story', section: 'news', area: 'conference', author: 'Synthetic Studio', body: BODY + ' From Studio.' }] }) });
    check('(Studio published over it)', res.status === 200 && row(d).published_via_studio === 1, `${res.status} ${row(d).slug}`);
  }, { d: studio, status: 423 });

  // The AI agent updates its own draft that no person has touched.
  const agentSend = (title) => fetch(BASE + '/api/agent/stories', { method: 'POST', headers: { Authorization: `Bearer ${AGENT}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ title, section: 'news', author: 'Synthetic Agent', body: BODY, sourceUrl: 'https://example.invalid/presence-1' }) }).then((x) => x.json());
  const made = await agentSend('Synthetic agent story');
  await expect('the AI agent’s update', 'The AI agent', 'updated this', () => agentSend('Synthetic agent story, again'), { d: made.id });

  // Unpublishing a story whose open draft has a time set also clears the time: it is the unpublishing that is named.
  const booked = await newDraft('ana');
  await act('ben', booked, 'publish');
  await req('ana', 'POST', '/api/admin/stories/edit', { slug: row(booked).slug });
  await act('ana', booked, 'schedule', { publish_at: '2027-05-01T09:00' });
  await expect('unpublishing a story with a scheduled draft', 'Synthetic Ben', 'took this off the site', async (d) => {
    await req('ben', 'POST', '/api/admin/stories/unpublish', { slug: row(d).slug });
    check('(the schedule was cleared)', row(d).publish_at === null);
  }, { d: booked });
  const reopened = await newDraft('ana');
  await act('ben', reopened, 'publish');
  await req('ana', 'POST', '/api/admin/stories/edit', { slug: row(reopened).slug });
  await expect('the AI agent reopening a dashboard draft', 'The AI agent', 'reopened this', async (d) => {
    await act('ben', d, 'publish');
    const res = await fetch(BASE + '/api/agent/stories/reopen', { method: 'POST', headers: { Authorization: `Bearer ${AGENT}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ slug: row(d).slug, requestId: 'synthetic-presence-reopen', changes: { title: 'Synthetic agent title' } }) });
    check('(the agent reopened it)', res.ok && row(d).status === 'in_review', `${res.status} ${await res.text()}`);
  }, { d: reopened });

  // Steps that do not change the content version are not a conflict.
  const calm = await newDraft('ana');
  r = await stale(calm, async () => {
    await req('ben', 'POST', `/admin/drafts/${calm}/notes`, { op: 'note', note: 'Synthetic note' });
    const work = String(row(calm).work_version);
    await req('ben', 'POST', `/admin/drafts/${calm}/notes`, { op: 'assign', assignee: String(PEOPLE.ben.id), due: '2027-01-01', work_version: work, shown_assignee: '', shown_due: '' });
    check('(a note was added and someone assigned)', one('SELECT COUNT(*) n FROM draft_notes WHERE draft_id = ?', calm).n === 1 && row(calm).assignee_id === PEOPLE.ben.id);
  });
  check('a note or an assignment does not count as a save: Ana’s save goes through', r.status === 200 && row(calm).title === 'Synthetic words that must not be lost', r.text.slice(0, 200));

  // Restoring an older save is a version-checked change too.
  const rest = await newDraft('ana');
  await save('ana', rest, { title: 'Synthetic second save' });
  const oldVersion = ver(rest), revision = one('SELECT id FROM draft_revisions WHERE draft_id = ? ORDER BY id DESC', rest).id;
  await save('ben', rest, { title: 'Synthetic Ben before restore' });
  r = await req('ana', 'POST', `/api/admin/drafts/${rest}/revisions`, { version: oldVersion, revisionId: String(revision) });
  check('a refused revision restore names who saved and when', r.status === 409 && /^Synthetic Ben saved this on /.test(r.data.lastChange ?? '') && row(rest).title === 'Synthetic Ben before restore', r.text.slice(0, 200));

  // Only for someone who may open the draft.
  const secret = await newDraft('ana', { title: 'Synthetic SECRET conflict' });
  r = await req('writer', 'POST', `/api/admin/drafts/${secret}/save`, { ...fieldsOf(secret), version: '1' }, { Accept: 'application/json' });
  check('a stale save on a hidden draft is a plain 404 with no name or time', r.status === 404 && !r.data.lastChange && !r.text.includes('Synthetic Ana'), r.text);

  // Without JavaScript: the plain form post lands on a page that says who.
  const plain = await newDraft('ana');
  const fields = fieldsOf(plain, { title: 'Synthetic plain stale' });
  await save('ben', plain, { title: 'Synthetic plain newer' });
  r = await req('ana', 'POST', `/api/admin/drafts/${plain}/save`, fields, { Accept: 'text/html' });
  const page = (await req('ana', 'GET', r.loc)).text;
  check('a plain form post’s conflict page names who saved and when', r.loc === `/admin/drafts/${plain}?e=conflict` && /id="changed-by"[^>]*>Latest change: Synthetic Ben saved this on [^<]+ Central Time\./.test(page), r.loc);
  check('...and an ordinary visit says nothing of the kind', !(await req('ana', 'GET', `/admin/drafts/${plain}`)).text.includes('id="changed-by"'));
  run("UPDATE users SET status = 'active' WHERE id = ?", PEOPLE.gone.id);
  section('conflicts');
}

// ================= (5) browser =================
const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'));
const errors = [];
async function context(token, { width = 1280, js = true, height = 850 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, javaScriptEnabled: js, bypassCSP: true });
  await ctx.addCookies([{ name: '__Host-imc_session', value: token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
  return ctx;
}
/** A real browser session on the draft. `page.beats` lists the heartbeats it sent. */
async function open(who, d, opts = {}) {
  const ctx = opts.ctx ?? (await context(PEOPLE[who].token, opts));
  const page = await ctx.newPage();
  page.beats = [];
  page.on('request', (r) => { if (r.url().endsWith('/presence')) page.beats.push({ at: Date.now(), body: r.postData() ?? '' }); });
  page.on('pageerror', (e) => errors.push(e.message));
  // Playwright does not list beacons among requests, so the goodbye is noted by the page itself.
  await page.addInitScript(() => {
    const send = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url, data) => { localStorage.setItem('testBeacon', String(data)); return send(url, data); };
  });
  await page.goto(`${BASE}/admin/drafts/${d}`, { waitUntil: 'load' });
  return page;
}
const note = (p) => p.locator('#presence-note');
const noteText = (p) => p.evaluate(() => (document.getElementById('presence-note').hidden ? '' : document.getElementById('presence-note').textContent));
const says = (p, text, ms = 8000) => until(async () => (await noteText(p)) === text, ms);
const watchLive = (p) => p.evaluate(() => {
  window.said = [];
  const live = document.getElementById('presence-live');
  new MutationObserver(() => window.said.push(live.textContent)).observe(live, { childList: true, characterData: true, subtree: true });
});
const setHidden = (p, hidden) => p.evaluate((h) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);
const where = (p, sel = '#f-title') => p.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return `${Math.round(r.top + scrollY)},${Math.round(r.left)},${scrollY}`; }, sel);
async function shot(p, name) { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${name}.png`) }); }
async function axeIds(p) {
  if (!process.env.AXE_JS) return [];
  if (!(await p.evaluate(() => !!window.axe))) await p.addScriptTag({ path: process.env.AXE_JS });
  return p.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(' ')}`)));
}
const smallTargets = (p) => p.evaluate(() => [...document.querySelectorAll('#ed-dock a, #ed-dock button')].filter((e) => e.offsetParent !== null || e.getClientRects().length).map((e) => [e.textContent.trim(), Math.round(e.getBoundingClientRect().height)]).filter(([, h]) => h < 44));

async function presenceInBrowsers() {
  for (const width of [390, 1280]) {
    const d = await newDraft('writer', { title: `Synthetic browser story ${width}` });
    const a = await open('ana', d, { width });
    await sleep(900);
    check(`${width}: alone, nothing is shown`, (await noteText(a)) === '' && (await a.locator('#ed-dock').evaluate((e) => e.offsetHeight)) === 0);
    const baseline = new Set(await axeIds(a));
    await watchLive(a);
    await a.locator('#f-title').focus();
    const place = await where(a);
    const t0 = Date.now();
    const b = await open('ben', d, { width });
    check(`${width}: the second person appears`, await says(a, 'Synthetic Ben is also editing this'), await noteText(a));
    console.log(`   appeared after ${Date.now() - t0} ms (interval ${FAST.PRESENCE_BEAT_MS} ms)`);
    check(`${width}: and the first is shown to the second at once`, await says(b, 'Synthetic Ana is also editing this'));
    check(`${width}: nothing on the page moved, and focus stayed where the person was typing`, (await where(a)) === place && (await a.evaluate(() => document.activeElement.id)) === 'f-title', `${place} ${await where(a)}`);
    check(`${width}: the notice takes no clicks`, await note(a).evaluate((e) => getComputedStyle(e).pointerEvents === 'none'));
    check(`${width}: the notice is on screen, above the phone's action bar`, await a.evaluate(() => { const n = document.getElementById('presence-note').getBoundingClientRect(); const bar = document.querySelector('.studio-mobile-actions'); const top = bar && bar.offsetHeight ? bar.getBoundingClientRect().top : innerHeight; return n.bottom <= top && n.top > 0 && n.right <= innerWidth; }));
    const beats = a.beats.length;
    await sleep(3000);
    const said = await a.evaluate(() => window.said);
    check(`${width}: said once to screen readers, not on every heartbeat`, a.beats.length - beats >= 3 && said.length === 1 && said[0] === 'Synthetic Ben is also editing this', `${a.beats.length - beats} beats, said ${JSON.stringify(said)}`);
    check(`${width}: the announcement is polite and the visible copy is not read twice`, await a.evaluate(() => document.getElementById('presence-live').getAttribute('aria-live') === 'polite' && document.getElementById('presence-note').getAttribute('aria-hidden') === 'true'));
    await shot(a, `presence-one-${width}`);
    check(`${width}: no new axe violations with the notice`, (await axeIds(a)).every((v) => baseline.has(v)), (await axeIds(a)).filter((v) => !baseline.has(v)).join(' | '));

    const c = await open('cal', d, { width });
    check(`${width}: two others`, await says(a, 'Synthetic Ben and Synthetic Cal are also editing this'), await noteText(a));
    const e = await open('dee', d, { width });
    check(`${width}: three others`, await says(a, 'Synthetic Ben and 2 others are also editing this'), await noteText(a));
    await shot(a, `presence-several-${width}`);
    check(`${width}: no sideways scroll`, await a.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    for (const p of [c, e]) await p.context().close();
    // c and e went without a goodbye here (the whole session was torn down), or with one; either way they clear.
    check(`${width}: they clear`, await says(a, 'Synthetic Ben is also editing this', 12000), await noteText(a));

    // Leaving: going to another page says goodbye, well before the 7 second expiry.
    const left = Date.now();
    await b.goto(`${BASE}/admin`);
    check(`${width}: leaving clears the notice at once, not at expiry`, await says(a, '', 4000) && Date.now() - left < 4000, `${Date.now() - left} ms`);
    check(`${width}: a goodbye was sent`, (await b.evaluate(() => localStorage.getItem('testBeacon') ?? '')).includes('leave=1'));
    check(`${width}: and said once`, (await a.evaluate(() => window.said.at(-1))) === 'No one else has this open now.');
    await b.goBack({ waitUntil: 'load' });
    check(`${width}: going back, they are there again`, await says(a, 'Synthetic Ben is also editing this'), await noteText(a));
    // Restored from the back/forward cache (the page is not reloaded): the events alone.
    await b.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
    check(`${width}: (pagehide) gone`, await says(a, '', 4000));
    const n = b.beats.length;
    await b.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    check(`${width}: a back/forward cache restore recovers at once`, (await says(a, 'Synthetic Ben is also editing this', 4000)) && b.beats.length > n);

    // Hidden tabs.
    await setHidden(b, true);
    await sleep(300);
    const quiet = b.beats.length, hiddenAt = Date.now();
    await sleep(2500);
    check(`${width}: a hidden tab sends nothing`, b.beats.length === quiet && !b.beats.some((x) => x.at > hiddenAt + 300), `${b.beats.length - quiet}`);
    check(`${width}: a short look elsewhere does not drop them`, (await noteText(a)) === 'Synthetic Ben is also editing this');
    check(`${width}: left hidden past the expiry, they are no longer shown`, await says(a, '', 9000));
    const back = Date.now();
    await setHidden(b, false);
    check(`${width}: on return it refreshes at once`, await until(() => b.beats.length > quiet, 1000) && b.beats.at(-1).at - back < 500, `${b.beats.at(-1).at - back} ms`);
    check(`${width}: and is shown again`, await says(a, 'Synthetic Ben is also editing this'));
    // A hidden tab that is watching pauses too, and catches up on return.
    await setHidden(a, true);
    await b.goto(`${BASE}/admin`);
    await sleep(1200);
    check(`${width}: a hidden watcher does not poll`, (await noteText(a)) === 'Synthetic Ben is also editing this');
    await setHidden(a, false);
    check(`${width}: and is up to date as soon as it is back`, await says(a, '', 1500));

    // The same person twice is not someone else.
    const a2 = await open('ana', d, { width });
    const a3 = await open('ana', d, { width });
    await sleep(2000);
    check(`${width}: two tabs and another browser of one person: nothing`, (await noteText(a)) === '' && (await noteText(a2)) === '' && (await noteText(a3)) === '');
    for (const p of [a, a2, a3, b]) await p.context().close();
  }
  // A Contributor sees names too, and a reader who cannot edit is not called an editor.
  const d = await newDraft('writer', { title: 'Synthetic writer view' });
  await act('writer', d, 'submit');
  const w = await open('writer', d);
  const a = await open('ana', d);
  check('a Contributor waiting for review is not said to be editing', await says(a, 'Synthetic Willa also has this open'), await noteText(a));
  check('and sees who is', await says(w, 'Synthetic Ana is also editing this'), await noteText(w));
  await w.context().close(); await a.context().close();
  // A closed draft has no heartbeat.
  const done = await newDraft('ana');
  await act('ana', done, 'publish');
  const c = await open('ana', done);
  await sleep(1200);
  check('a published draft’s page sends no heartbeat', c.beats.length === 0);
  await c.context().close();
  section('presence in browsers');
}

function totp(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret.replace(/\s/g, '')].map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac('sha1', key).update(counter).digest();
  const at = h[h.length - 1] & 15;
  return String((h.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
const PASSWORD = 'synthetic-pass-phrase-182';
/** Gives `who` a password and an authenticator through the real set-up pages. Returns the secret. */
async function enrol(who) {
  run('INSERT OR REPLACE INTO password_credentials (user_id, hash, updated_at) VALUES (?, ?, ?)', PEOPLE[who].id, await hashPassword(PASSWORD), Date.now());
  const cookieOf = (r) => r.cookies.map((c) => c.split(';')[0]).find((c) => c.startsWith('__Host-imc_session=') && !c.endsWith('='))?.split('=')[1];
  let r = await req(null, 'POST', '/admin/login', { email: `${who}@synthetic.invalid`, password: PASSWORD });
  let token = cookieOf(r);
  r = await req(token, 'GET', '/admin/2fa/setup');
  const secret = /([A-Z2-7]{4}(?: [A-Z2-7]{1,4}){5,})/.exec(r.text)?.[1];
  await req(token, 'POST', '/admin/2fa/setup', { code: totp(secret) });
  run('UPDATE totp_credentials SET last_used_step = 0 WHERE user_id = ?', PEOPLE[who].id);
  return secret;
}

async function signedOut() {
  person('eve', 'Synthetic Eve');
  const secret = await enrol('eve');
  for (const width of [390, 1280]) {
    const d = await newDraft('ana', { title: `Synthetic signed out ${width}` });
    const token = addSession(PEOPLE.eve.id);
    const ctx = await context(token, { width });
    const e = await open('eve', d, { ctx });
    const a = await open('ana', d, { width });
    check(`${width}: (both there)`, await says(e, 'Synthetic Ana is also editing this'));
    const baseline = new Set(await axeIds(e));
    await e.locator('#f-title').fill(`Synthetic typed before signing out ${width}`);
    await e.locator('#f-title').focus();
    const place = await where(e);
    run('DELETE FROM sessions WHERE user_id = ?', PEOPLE.eve.id);
    check(`${width}: a session that has ended is said so`, await until(() => e.locator('#signed-out').isVisible()), '');
    const text = await e.locator('#signed-out').innerText();
    check(`${width}: with what to do, and the text is still there`, /signed out/.test(text) && /Your text is still on this page/.test(text) && /anything not yet saved is saved by itself/.test(text) && (await e.inputValue('#f-title')) === `Synthetic typed before signing out ${width}`, text);
    check(`${width}: it learns nothing more about who is there`, (await noteText(e)) === '');
    // The one move allowed: a control the message would cover completely is brought clear of it (WCAG 2.4.11).
    const covered = () => e.evaluate(() => document.getElementById('f-title').getBoundingClientRect().top >= document.getElementById('ed-dock').getBoundingClientRect().top - 1);
    const moved = (await where(e)).split(',').slice(0, 2).join() !== place.split(',').slice(0, 2).join();
    check(`${width}: the message took no focus, pushed nothing, and does not hide the field being typed in`, !moved && !(await covered()) && (await e.evaluate(() => document.activeElement.id)) === 'f-title', `${place} ${await where(e)}`);
    check(`${width}: the link opens in a new tab`, (await e.locator('[data-sign-in-again]').getAttribute('target')) === '_blank' && (await e.locator('#signed-out').getAttribute('role')) === 'alert');
    check(`${width}: 44px`, (await smallTargets(e)).length === 0, JSON.stringify(await smallTargets(e)));
    check(`${width}: no new axe violations signed out`, (await axeIds(e)).every((v) => baseline.has(v)), (await axeIds(e)).filter((v) => !baseline.has(v)).join(' | '));
    await shot(e, `signed-out-${width}`);
    const n = e.beats.length;
    await sleep(2500);
    check(`${width}: and it has stopped`, e.beats.length === n, `${e.beats.length - n} more`);
    check(`${width}: the others stop seeing them`, await says(a, '', 10000));

    // The real way back: the link, password, code, in the new tab; then the first tab.
    const [tab] = await Promise.all([ctx.waitForEvent('page'), e.locator('[data-sign-in-again]').click()]);
    await tab.waitForLoadState('load');
    check(`${width}: the new tab is the sign-in page`, new URL(tab.url()).pathname === '/admin/login', tab.url());
    await tab.fill('#email', 'eve@synthetic.invalid');
    await tab.fill('#password', PASSWORD);
    await Promise.all([tab.waitForURL(/\/admin\/2fa/), tab.locator('form:has(#password) button[type=submit]').click()]);
    run('UPDATE totp_credentials SET last_used_step = 0 WHERE user_id = ?', PEOPLE.eve.id);
    await tab.fill('input[name=code]', totp(secret));
    await Promise.all([tab.waitForURL((u) => u.pathname === '/admin/account'), tab.locator('form:has(input[name=code]) button[type=submit]').first().click()]);
    await tab.close();
    // Returning to the tab (a headless browser does not switch tabs, so say so).
    await e.evaluate(() => window.dispatchEvent(new Event('focus')));
    check(`${width}: back in the first tab, the message goes`, await until(() => e.locator('#signed-out').isHidden()));
    check(`${width}: and what was typed is saved`, await until(() => row(d).title === `Synthetic typed before signing out ${width}`), row(d).title);
    await e.locator('#f-title').fill(`Synthetic saved after signing in ${width}`);
    if (width === 390) await e.locator('#mobile-save-btn').click();
    else await e.locator('#save-btn').click();
    check(`${width}: and Save works`, await until(() => row(d).title === `Synthetic saved after signing in ${width}`), row(d).title);
    check(`${width}: and others see them again`, await says(a, 'Synthetic Eve is also editing this'));

    // Two-step sign-in wanted again.
    run('UPDATE sessions SET mfa_passed = 0 WHERE user_id = ?', PEOPLE.eve.id);
    check(`${width}: two-step needed again is said so`, await until(async () => (await e.locator('#signed-out').isVisible()) && /Two-step sign-in is needed again/.test(await e.locator('#signed-out').innerText())));
    run('DELETE FROM sessions WHERE user_id = ?', PEOPLE.eve.id);

    // A save that finds it first (no heartbeat yet) says the same.
    const quietCtx = await context(addSession(PEOPLE.eve.id), { width });
    await quietCtx.route('**/presence', (route) => route.fulfill({ json: { ok: true, others: [] } }));
    const s = await open('eve', d, { ctx: quietCtx });
    await s.locator('#f-title').fill('Synthetic found by the save');
    run('DELETE FROM sessions WHERE user_id = ?', PEOPLE.eve.id);
    if (width === 390) await s.locator('#mobile-save-btn').click();
    else await s.locator('#save-btn').click();
    check(`${width}: a save on an ended session shows the message`, await until(() => s.locator('#signed-out').isVisible()));
    check(`${width}: and says it was not saved`, /^Not saved$/.test(await s.locator('#save-status').textContent()) && row(d).title !== 'Synthetic found by the save');
    await quietCtx.close();
    await ctx.close(); await a.context().close();
  }
  section('signed out');
}

async function conflictsInBrowsers() {
  for (const width of [390, 1280]) {
    const d = await newDraft('ana', { title: `Synthetic conflict ${width}` });
    const a = await open('ana', d, { width });
    await a.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const baseline = new Set(await axeIds(a));
    await a.locator('#f-title').fill('Synthetic words Ana typed');
    await save('ben', d, { title: 'Synthetic title from Ben' });
    const place = await where(a);
    if (width === 390) await a.locator('#mobile-save-btn').click();
    else await a.locator('#save-btn').click();
    await a.locator('#conflict').waitFor({ state: 'visible' });
    const banner = await a.locator('#conflict').innerText();
    check(`${width}: it says who saved and when, in Central Time`, /Synthetic Ben saved this on .+ Central Time\. Your changes were not saved\./.test(banner) && CENTRAL.test(banner), banner);
    check(`${width}: the typed words are still in the form, and nothing was overwritten`, (await a.inputValue('#f-title')) === 'Synthetic words Ana typed' && row(d).title === 'Synthetic title from Ben');
    check(`${width}: the page did not move`, (await where(a)) === place, `${place} ${await where(a)}`);
    check(`${width}: there is no "save anyway"`, !/anyway|overwrite/i.test(banner));
    check(`${width}: 44px`, (await smallTargets(a)).length === 0, JSON.stringify(await smallTargets(a)));
    await a.locator('[data-copy-unsaved]').click();
    await a.waitForFunction(() => document.querySelector('[data-copy-status]').textContent);
    check(`${width}: Copy my text copies what was typed`, (await a.evaluate(() => navigator.clipboard.readText())).includes('Synthetic words Ana typed'));
    check(`${width}: no new axe violations with the conflict`, (await axeIds(a)).every((v) => baseline.has(v)), (await axeIds(a)).filter((v) => !baseline.has(v)).join(' | '));
    await shot(a, `conflict-${width}`);
    // The plain fallback when the clipboard is refused.
    await a.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error('no')); });
    await a.locator('[data-copy-unsaved]').click();
    await a.locator('[data-copy-unsaved]').click();
    const boxes = a.locator('#conflict textarea');
    check(`${width}: without the clipboard there is one box to copy from`, (await boxes.count()) === 1 && (await boxes.inputValue()).includes('Synthetic words Ana typed'), `${await boxes.count()}`);
    await shot(a, `conflict-fallback-${width}`);
    const [latest] = await Promise.all([a.context().waitForEvent('page'), a.locator('[data-conflict-latest]').click()]);
    await latest.waitForLoadState('load');
    check(`${width}: the latest version opens in a new tab`, (await latest.inputValue('#f-title')) === 'Synthetic title from Ben');
    check(`${width}: and this tab keeps the words`, (await a.inputValue('#f-title')) === 'Synthetic words Ana typed' && new URL(a.url()).search === '');
    await latest.close();
    await a.context().close();
  }
  // Autosave: the same message, no focus or scroll change, once.
  const d = await newDraft('ana', { title: 'Synthetic autosave conflict', body: `${BODY}\n\n`.repeat(30) });
  const a = await open('ana', d, { width: 390 });
  const saves = [];
  a.on('request', (r) => { if (r.url().endsWith('/save')) saves.push(Date.now()); });
  await a.locator('#f-body').click();
  await a.keyboard.press('End');
  await a.keyboard.type(' Synthetic autosaved words.');
  await save('ben', d, { title: 'Synthetic Ben while Ana types' });
  await a.evaluate(() => {
    window.alerts = 0;
    new MutationObserver(() => window.alerts++).observe(document.getElementById('conflict'), { attributes: true, childList: true, characterData: true, subtree: true });
    window.statuses = [];
    const s = document.getElementById('save-status');
    new MutationObserver(() => window.statuses.push(s.textContent)).observe(s, { childList: true, characterData: true, subtree: true });
  });
  const scroll = await a.evaluate(() => scrollY), place = await where(a, '#f-body');
  await a.locator('#conflict').waitFor({ state: 'visible', timeout: 30000 });
  check('autosave: the banner names who saved', /Synthetic Ben saved this on /.test(await a.locator('#conflict').innerText()));
  check('autosave: focus and scroll stay where they were, and the text does not move', (await a.evaluate(() => document.activeElement.id)) === 'f-body' && (await a.evaluate(() => scrollY)) === scroll && (await where(a, '#f-body')) === place, `${scroll} ${await a.evaluate(() => scrollY)}`);
  await a.keyboard.type(' More synthetic words.');
  const counts = await a.evaluate(() => [window.alerts, window.statuses.length]);
  await sleep(22000); // past the next autosave
  check('autosave: said once, and not tried again', saves.length === 1 && JSON.stringify(await a.evaluate(() => [window.alerts, window.statuses.length])) === JSON.stringify(counts), `${saves.length} saves ${JSON.stringify(counts)} ${await a.evaluate(() => window.statuses)}`);
  check('autosave: the words are all still there', /autosaved words\. More synthetic words\./.test(await a.inputValue('#f-body')));
  await a.context().close();
  section('conflicts in browsers');
}

// ================= the review's findings =================
const warns = (p) => p.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
const words = (p) => p.locator('#conflict [data-conflict-text]').textContent();
const cookie = (token) => ({ name: '__Host-imc_session', value: token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' });
const refocus = (p) => p.evaluate(() => window.dispatchEvent(new Event('focus')));
const pressSave = async (p) => ((await p.locator('#save-btn').isVisible()) ? p.locator('#save-btn') : p.locator('#mobile-save-btn')).click();
function counted(p) {
  p.saves = 0;
  p.on('request', (r) => { if (r.url().endsWith('/save')) p.saves++; });
  return p;
}
const NO_MORE = 'You can’t change this draft any more, so your changes were not saved.';

/** M1, L5 and the wait for the next autosave share one 23 second pause. */
async function finalRefusals() {
  person('demo', 'Synthetic Demo');
  person('dis', 'Synthetic Dis');
  person('yedit', 'Synthetic Yedit', 'editor', 'section', ['youth']);
  const cases = [
    ['a Contributor whose draft is published', 'writer', {}, (d) => act('ben', d, 'publish'), 404],
    ['a Contributor whose draft is rejected', 'writer', {}, (d) => act('ben', d, 'reject', { note: 'Synthetic' }), 403],
    ['a section editor whose draft moves section', 'yedit', { section: 'youth', area: 'youth' }, (d) => save('ana', d, { section: 'news', area: 'conference' }), 404],
    ['a person demoted to Contributor', 'demo', {}, () => run("UPDATE users SET access = 'contributor' WHERE id = ?", PEOPLE.demo.id), 404],
    ['a person who is disabled', 'dis', {}, () => run("UPDATE users SET status = 'disabled' WHERE id = ?", PEOPLE.dis.id), 401],
  ];
  const pages = [];
  for (const [label, who, over, change, status] of cases) {
    const d = await newDraft(who === 'writer' ? 'writer' : 'ana', { title: `Synthetic ${label}`, ...over });
    const p = counted(await open(who, d));
    await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await p.locator('#f-title').fill(`Synthetic typed by ${label}`);
    await change(d);
    const answers = [];
    p.on('response', (r) => { if (r.url().endsWith('/save')) answers.push(r.status()); });
    await pressSave(p);
    const banner = p.locator(status === 401 ? '#signed-out' : '#conflict');
    check(`${label}: a banner says it was not saved`, await until(() => banner.isVisible(), 5000), await p.locator('#save-status').textContent());
    check(`${label}: (the server answered ${status}, as before)`, answers[0] === status, answers.join());
    if (status !== 401) {
      check(`${label}: in words that give nothing away`, (await words(p)) === NO_MORE, await words(p));
      check(`${label}: with no link to a page they cannot open`, !(await p.locator('[data-conflict-latest]').isVisible()) && !(await p.locator('[data-conflict-reload]').isVisible()));
    }
    check(`${label}: the text is kept, and leaving warns`, (await p.inputValue('#f-title')) === `Synthetic typed by ${label}` && (await warns(p)));
    await p.locator(status === 401 ? '[data-copy-signed-out]' : '[data-copy-unsaved]').click();
    check(`${label}: and can be copied`, await until(async () => (await p.evaluate(() => navigator.clipboard.readText())).includes(`Synthetic typed by ${label}`), 3000));
    check(`${label}: after copying, leaving does not warn`, !(await warns(p)));
    await p.locator('#f-title').press('End');
    await p.keyboard.type('!');
    check(`${label}: typing more, it warns again`, await warns(p));
    pages.push({ p, label, status, saves: p.saves });
  }
  // A refusal the person can put right is not final: a section taken from them after the page was opened.
  {
    person('two', 'Synthetic Tova', 'editor', 'section', ['youth', 'news']);
    const d = await newDraft('ana', { title: 'Synthetic two sections', section: 'youth', area: 'youth' });
    const p = counted(await open('two', d));
    run("DELETE FROM user_sections WHERE user_id = ? AND section = 'news'", PEOPLE.two.id);
    const choose = (key) => p.locator('#f-section').evaluate((e, v) => { e.value = v; e.dispatchEvent(new Event('change', { bubbles: true })); e.dispatchEvent(new Event('input', { bubbles: true })); }, key);
    await p.locator('#f-title').fill('Synthetic two sections, changed');
    await choose('news');
    await pressSave(p);
    check('a section that is not theirs: the page says so, and is not given up', await until(async () => /sections you look after/.test(await p.locator('#save-status').textContent()), 5000) && !(await p.locator('#conflict').isVisible()), await p.locator('#save-status').textContent());
    await choose('youth');
    await pressSave(p);
    check('...choosing their own section again saves', await until(() => one('SELECT title FROM drafts WHERE id = ?', d).title === 'Synthetic two sections, changed', 5000), await p.locator('#save-status').textContent());
    await p.close();
  }
  // A page the server cannot save as it stands (L5).
  person('long', 'Synthetic Long');
  const d = await newDraft('ana');
  const token = addSession(PEOPLE.long.id);
  const ctx = await context(token);
  const bad = counted(await open('long', d, { ctx }));
  await bad.locator('[name=keyPoint0]').evaluate((e) => { e.removeAttribute('maxlength'); e.value = 'k'.repeat(200); e.dispatchEvent(new Event('input', { bubbles: true })); });
  await pressSave(bad);
  check('a save refused as it stands says why', await until(async () => /key point/i.test(await bad.locator('#save-status').textContent()), 5000), await bad.locator('#save-status').textContent());
  await sleep(1500); // the private preview is asked for after a change: that is activity, and done by now
  const idle = Date.now() - 7200_000;
  run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', idle, sha(token));
  const beats = pages.map((x) => x.p.beats.length);
  await sleep(23000);
  check('it is not tried again, so it does not keep the session alive', bad.saves === 1 && one('SELECT last_seen_at l FROM sessions WHERE id = ?', sha(token)).l === idle, `${bad.saves} saves`);
  pages.forEach((x, i) => {
    check(`${x.label}: autosave has stopped`, x.p.saves === x.saves, `${x.saves} -> ${x.p.saves}`);
    check(`${x.label}: the heartbeat has stopped`, x.p.beats.length === beats[i], `${beats[i]} -> ${x.p.beats.length}`);
  });
  await bad.locator('[name=keyPoint0]').fill('Synthetic short point');
  check('after a change it saves again by itself', await until(() => row(d).key_points.includes('Synthetic short point'), 25000), row(d).key_points);
  await ctx.close();
  for (const x of pages) await x.p.context().close();
  run("UPDATE users SET status = 'active' WHERE id = ?", PEOPLE.dis.id);
  section('final refusals');
}

/** M2: what leaving the page does after a conflict. */
async function leaving() {
  const d = await newDraft('ana');
  const p = await open('ana', d);
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  let dialogs = 0, answer = false;
  p.on('dialog', (x) => { dialogs++; void (answer ? x.accept() : x.dismiss()); });
  await p.locator('#f-title').fill('Synthetic unsaved words');
  await save('ben', d, { title: 'Synthetic from Ben' });
  await pressSave(p);
  await p.locator('#conflict').waitFor({ state: 'visible' });
  await p.goto(`${BASE}/admin`, { timeout: 3000 }).catch(() => {});
  check('after a conflict, leaving asks first (the browser’s own warning), and staying keeps the text', dialogs === 1 && new URL(p.url()).pathname === `/admin/drafts/${d}` && (await p.inputValue('#f-title')) === 'Synthetic unsaved words', `${dialogs} ${p.url()}`);
  dialogs = 0; answer = true;
  await Promise.all([p.waitForEvent('load'), p.locator('[data-conflict-reload]').click()]);
  check('pressing Reload on purpose does not ask', dialogs === 0 && (await p.inputValue('#f-title')) === 'Synthetic from Ben', `${dialogs}`);
  // Signed out with nothing typed: nothing to lose.
  run('DELETE FROM sessions WHERE user_id = ?', PEOPLE.ana.id);
  await p.locator('#signed-out').waitFor({ state: 'visible' });
  check('signed out with nothing unsaved, leaving does not warn', !(await warns(p)));
  await p.locator('#f-title').fill('Synthetic typed while signed out');
  check('...and with something typed it does', await warns(p));
  PEOPLE.ana.token = addSession(PEOPLE.ana.id);
  await p.context().close();
  section('leaving');
}

/** M3: somebody else signs in on the same computer. */
async function otherPerson() {
  const d = await newDraft('ana', { title: 'Synthetic shared computer' });
  const headers = (id) => ({ Accept: 'application/json', 'X-Page-User': String(id) });
  const before = JSON.stringify(row(d));
  let r = await req('ben', 'POST', `/api/admin/drafts/${d}/save`, fieldsOf(d, { title: 'Synthetic not mine' }), headers(PEOPLE.ana.id));
  check('a save sent by Ana’s page under Ben’s session is refused with its own reason', r.status === 409 && r.data.reason === 'other_user' && JSON.stringify(row(d)) === before, r.text.slice(0, 200));
  r = await req('ben', 'POST', `/api/admin/drafts/${d}/presence`, { tab: 'sharedpc00001', n: '1' }, { 'X-Page-User': String(PEOPLE.ana.id) });
  check('...so is the heartbeat, which lists nobody', r.status === 409 && r.data.reason === 'other_user' && !r.text.includes('Synthetic Ana'), r.text);
  r = await req('ben', 'POST', `/api/admin/drafts/${d}/revisions`, { version: ver(d), revisionId: '1' }, headers(PEOPLE.ana.id));
  check('...and a revision restore', r.status === 409 && r.data.reason === 'other_user');
  r = await req('ben', 'POST', `/api/admin/drafts/${d}/publish`, { version: ver(d), page_user: String(PEOPLE.ana.id) }, { Accept: 'text/html' });
  check('...and a button posted from that page', r.status === 303 && r.loc === `/admin/drafts/${d}?e=other_user` && row(d).status !== 'published', `${r.status} ${r.loc}`);
  check('(the page says why)', /Someone else is signed in on this computer now/.test((await req('ben', 'GET', r.loc)).text));
  const hidden = await newDraft('ana', { title: 'Synthetic SECRET shared' });
  const a = await req('writer', 'POST', `/api/admin/drafts/${hidden}/save`, {}, headers(PEOPLE.ana.id)), b = await req('writer', 'POST', '/api/admin/drafts/99999999/save', {}, headers(PEOPLE.ana.id));
  check('the refusal says nothing about the draft', a.status === b.status && a.text === b.text, `${a.status} ${b.status}`);
  r = await req('ben', 'POST', `/api/admin/drafts/${d}/save`, fieldsOf(d, { title: 'Synthetic no id' }), { Accept: 'application/json' });
  check('with no id (an older tab, no JavaScript) a save works as before', r.status === 200 && row(d).title === 'Synthetic no id');
  r = await req('ana', 'POST', `/api/admin/drafts/${hidden}/save`, fieldsOf(hidden), headers(PEOPLE.ben.id));
  check('the id gives no rights and takes none away: a wrong one only refuses', r.status === 409);

  const anaToken = addSession(PEOPLE.ana.id);
  const ctx = await context(anaToken);
  const p = counted(await open('ana', d, { ctx }));
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await p.locator('#f-title').fill('Synthetic typed by Ana');
  run('DELETE FROM sessions WHERE id = ?', sha(anaToken));
  await p.locator('#signed-out').waitFor({ state: 'visible' });
  await ctx.addCookies([cookie(PEOPLE.ben.token)]);
  await refocus(p);
  check('another person signs in: the page says so', await until(async () => /Someone else is signed in on this computer\./.test(await p.locator('#signed-out').innerText()), 4000), await p.locator('#signed-out').innerText());
  await sleep(1500);
  check('...and nothing was saved under their name', row(d).title === 'Synthetic no id' && row(d).updated_by === PEOPLE.ben.id && p.saves === 0, `${row(d).title} ${p.saves}`);
  await pressSave(p);
  await sleep(1000);
  check('...not by pressing Save either', row(d).title === 'Synthetic no id' && (await p.locator('#signed-out').isVisible()));
  await p.locator('[data-copy-signed-out]').click();
  check('...and Copy is still there', await until(async () => (await p.evaluate(() => navigator.clipboard.readText())).includes('Synthetic typed by Ana'), 3000));
  await ctx.addCookies([cookie(PEOPLE.ana.token)]);
  await refocus(p);
  check('the first person signs in again: it is saved by itself, under their name', await until(() => row(d).title === 'Synthetic typed by Ana', 5000) && row(d).updated_by === PEOPLE.ana.id && (await p.locator('#signed-out').isHidden()), row(d).title);
  // Somebody else signs in while the page is open and this one never saw a signed-out moment.
  await ctx.addCookies([cookie(PEOPLE.ben.token)]);
  await p.locator('#f-title').fill('Synthetic typed by Ana later');
  await pressSave(p);
  await sleep(1000);
  check('a sign-in switched in another tab is caught the same way', row(d).title === 'Synthetic typed by Ana' && /Someone else is signed in on this computer/.test(await p.locator('#signed-out').innerText()), row(d).title);
  await ctx.close();
  section('another person');
}

/** M4, and the offset above the phone's action bar. */
async function smallScreens() {
  const long = `${BODY}\n\n`.repeat(4);
  for (const [width, height] of [[390, 780], [390, 420], [640, 400], [320, 480]]) {
    const at = `${width}x${height}`;
    const d = await newDraft('ana', { title: `Synthetic small ${at}`, body: long });
    const p = counted(await open('ana', d, { width, height }));
    const b = await open('ben', d);
    await says(p, 'Synthetic Ben is also editing this');
    const gap = () => p.evaluate(() => { const bar = document.querySelector('.studio-mobile-actions'); const dock = document.getElementById('ed-dock'); const low = dock.getBoundingClientRect().bottom; return bar && bar.offsetHeight ? Math.round(bar.getBoundingClientRect().top - low) : null; });
    if (width <= 650) check(`${at}: the notice sits just above the action bar`, (await gap()) >= 4 && (await gap()) <= 12, String(await gap()));
    await p.locator('#f-title').fill('Synthetic mine');
    await save('ben', d, { title: 'Synthetic theirs' });
    await pressSave(p);
    await p.locator('#conflict').waitFor({ state: 'visible' });
    if (width <= 650) check(`${at}: and so does the message`, (await gap()) >= 4 && (await gap()) <= 12, String(await gap()));
    if (SHOTS && height < 780) await shot(p, `small-conflict-${at}`);
    /** Is the control that has focus completely covered? */
    const hidden = () => p.evaluate(() => {
      const e = document.activeElement;
      if (!e || e === document.body || e.closest('#ed-dock')) return null;
      const r = e.getBoundingClientRect();
      if (!r.height || !r.width) return null;
      const bar = document.querySelector('.studio-mobile-actions');
      if (bar && bar.contains(e)) return null;
      const dock = document.getElementById('ed-dock').getBoundingClientRect();
      const under = !!dock.height && r.top >= dock.top - 1 && r.left >= dock.left - 4 && r.right <= dock.right + 4;
      const out = r.bottom <= 0 || r.top >= (bar && bar.offsetHeight ? bar.getBoundingClientRect().top : innerHeight) - 1;
      return under || out ? `${e.tagName} ${e.textContent.trim().slice(0, 30) || e.getAttribute('name')} ${Math.round(r.top)}` : null;
    });
    const walk = async () => {
      await p.evaluate(() => window.scrollTo(0, 0));
      await p.locator('#f-title').focus();
      const found = [];
      for (let i = 0; i < 40; i++) {
        await p.keyboard.press('Tab');
        await sleep(60);
        const h = await hidden();
        if (h) found.push(h);
      }
      return found;
    };
    const covered = await walk();
    check(`${at}: with the message up, no control that takes focus is completely hidden`, covered.length === 0, covered.slice(0, 4).join(' | '));
    await p.locator('.ed-keypoints-group > summary').evaluate((e) => { window.scrollTo(0, 0); window.scrollTo(0, e.getBoundingClientRect().top - (innerHeight - 200)); e.focus({ preventScroll: true }); });
    await sleep(200);
    check(`${at}: "Key points" is in view when it takes focus`, (await hidden()) === null, String(await hidden()));
    check(`${at}: Hide is in view without scrolling the message`, await p.evaluate(() => { const dock = document.getElementById('ed-dock').getBoundingClientRect(), h = document.querySelector('#conflict [data-msg-hide]').getBoundingClientRect(); return h.height >= 44 && h.top >= dock.top - 1 && h.bottom <= dock.bottom + 1; }));
    await p.locator('#conflict [data-msg-hide]').click();
    const folded = await p.locator('#conflict').evaluate((e) => ({ h: e.offsetHeight, text: e.innerText.trim() }));
    check(`${at}: Hide leaves one line, "Not saved. Show"`, folded.h <= 60 && folded.text === 'Not saved. Show', JSON.stringify(folded));
    check(`${at}: 44px`, (await smallTargets(p)).length === 0, JSON.stringify(await smallTargets(p)));
    check(`${at}: the state is kept: still unsaved, still not retried, focus on Show`, (await warns(p)) && p.saves === 1 && (await p.evaluate(() => document.activeElement.hasAttribute('data-msg-show'))));
    if (SHOTS && height < 780) await shot(p, `small-hidden-${at}`);
    await p.locator('#conflict [data-msg-show]').click();
    check(`${at}: Show brings it back`, await p.locator('[data-copy-unsaved]').isVisible() && !(await p.locator('#conflict [data-msg-show]').isVisible()));
    run('DELETE FROM sessions WHERE user_id = ?', PEOPLE.ana.id);
    await p.locator('#conflict [data-msg-hide]').click();
    await p.evaluate(() => window.dispatchEvent(new Event('focus')));
    PEOPLE.ana.token = addSession(PEOPLE.ana.id);
    await b.context().close(); await p.context().close();
    // The signed-out message folds the same way.
    const s = await open('ana', d, { width, height });
    run('DELETE FROM sessions WHERE user_id = ?', PEOPLE.ana.id);
    await s.locator('#signed-out').waitFor({ state: 'visible' });
    if (SHOTS && height < 780) await shot(s, `small-signed-out-${at}`);
    await s.locator('#signed-out [data-msg-hide]').click();
    check(`${at}: the signed-out message folds to one line too`, (await s.locator('#signed-out').evaluate((e) => e.offsetHeight)) <= 60);
    PEOPLE.ana.token = addSession(PEOPLE.ana.id);
    await s.context().close();
  }
  section('small screens');
}

/** L1, L2 and L4. */
async function stillness() {
  const long = `${BODY}\n\n`.repeat(8);
  for (const width of [390, 1280]) {
    const d = await newDraft('ana', { title: `Synthetic still ${width}`, body: long });
    const p = await open('ana', d, { width, height: 780 });
    const b = await open('ben', d);
    await says(p, 'Synthetic Ben is also editing this');
    await p.locator('#f-body').click();
    await p.evaluate(() => window.scrollTo(0, 1e7));
    await sleep(400);
    const place = async () => `${await p.evaluate(() => scrollY)},${await p.evaluate(() => Math.round(document.getElementById('f-body').getBoundingClientRect().top))}`;
    const was = await place();
    await b.goto(`${BASE}/admin`);
    await says(p, '');
    await sleep(500);
    check(`${width}: at the end of the page, the notice leaving moves nothing`, (await place()) === was, `${was} -> ${await place()}`);
    // No connection.
    await p.evaluate(() => window.scrollTo(0, 0));
    await p.locator('#f-title').fill(`Synthetic offline ${width}`);
    const title = await where(p, '#f-body');
    await p.context().setOffline(true);
    await pressSave(p);
    check(`${width}: no connection is said in a few words`, await until(async () => (await p.locator('#save-status').textContent()) === 'Could not save', 5000), await p.locator('#save-status').textContent());
    check(`${width}: and the text does not move`, (await where(p, '#f-body')) === title, `${title} -> ${await where(p, '#f-body')}`);
    await p.context().setOffline(false);
    // The save arrives, the answer does not.
    let first = true;
    await p.route('**/save', async (route) => {
      if (!first) return route.continue();
      first = false;
      await route.fetch();
      await route.abort();
    });
    await pressSave(p);
    check(`${width}: (the save went through, the answer was lost)`, await until(() => row(d).title === `Synthetic offline ${width}`, 5000));
    await sleep(300);
    await pressSave(p);
    await p.locator('#conflict').waitFor({ state: 'visible' });
    check(`${width}: the next save says it may have gone through, and does not claim it was not saved`, (await words(p)) === 'You saved this in another tab, or your last save did go through. Open the latest version to check.', await words(p));
    await b.context().close(); await p.context().close();
  }
  section('stillness');
}

// ================= third round =================
const LONG = Array.from({ length: 30 }, (_, i) => `Paragraph number ${i} of synthetic words for the test page.`).join('\n\n');
const PRESS_MS = 130;
const scrollNow = (p) => p.evaluate(() => window.scrollY);
const dockTop = async (p) => (await p.locator('#ed-dock').boundingBox()).y;
async function hold(p, x, y) {
  await p.mouse.move(x, y);
  await p.mouse.down();
  await sleep(PRESS_MS);
  await p.mouse.up();
  await sleep(200);
}
/** Puts `target` so that its lowest `cover` pixels are behind the floating messages. */
async function partlyUnder(p, target, cover) {
  await p.evaluate(() => document.activeElement.blur());
  await target.evaluate((e, c) => window.scrollBy({ top: e.getBoundingClientRect().bottom - document.getElementById('ed-dock').getBoundingClientRect().top - c, behavior: 'instant' }), cover);
  await sleep(150);
}

/** N1: a press is never moved out from under the finger or mouse. */
async function presses() {
  for (const height of [780, 420]) for (const banner of [false, true]) {
    const at = `390x${height}${banner ? ' with the message' : ' with the notice'}`;
    const d = await newDraft('ana', { title: `Synthetic presses ${at}`, body: LONG });
    const p = await open('ana', d, { width: 390, height });
    const b = await open('ben', d);
    await says(p, 'Synthetic Ben is also editing this');
    if (banner) {
      await p.locator('#f-title').fill('Synthetic mine');
      await save('ben', d, { title: 'Synthetic theirs' });
      await pressSave(p);
      await p.locator('#conflict').waitFor({ state: 'visible' });
      await sleep(300);
    }
    const lost = [];
    for (const name of ['Key points', 'Photo layout']) {
      const target = p.locator('.editor-studio summary', { hasText: name }).first();
      for (const cover of [6, 14, 22]) {
        await partlyUnder(p, target, cover);
        const box = await target.boundingBox(), y = (await dockTop(p)) - 5;
        const was = await target.evaluate((e) => e.parentElement.open), scroll = await scrollNow(p);
        await hold(p, box.x + 60, y);
        if ((await target.evaluate((e) => e.parentElement.open)) === was || Math.abs((await scrollNow(p)) - scroll) > 1) lost.push(`${name} ${cover}px: moved ${(await scrollNow(p)) - scroll}`);
      }
    }
    check(`${at}: a pressed button that is partly covered works and nothing moves`, lost.length === 0, lost.join('; '));
    // In the text box: the caret goes where the press was.
    const body = p.locator('#f-body');
    const jumps = [];
    for (const from of [30, 80, 140]) {
      await p.evaluate(() => document.activeElement.blur());
      const top = await dockTop(p);
      await body.evaluate((e, t) => window.scrollTo({ top: e.getBoundingClientRect().top + scrollY - t, behavior: 'instant' }), Math.max(10, top - from));
      await sleep(150);
      const scroll = await scrollNow(p), box = await body.boundingBox();
      await hold(p, box.x + 100, box.y + 14);
      const caret = await body.evaluate((e) => [e.selectionStart, document.activeElement === e]);
      if ((await scrollNow(p)) !== scroll || !caret[1]) jumps.push(`${from}: moved ${(await scrollNow(p)) - scroll}, focused ${caret[1]}`);
    }
    check(`${at}: a press in the text box moves nothing`, jumps.length === 0, jumps.join('; '));
    // Dragging across words selects them.
    await body.evaluate((e) => { e.setSelectionRange(0, 0); e.scrollTop = 0; e.blur(); });
    // Away from the edges where the editor's own scroll margins (unchanged by this) make a drag scroll the page, with or
    // without any message. A short screen has no such room above a full message, so it is folded first.
    if (banner && height < 500) await p.locator('#conflict [data-msg-hide]').click();
    await p.evaluate(() => document.activeElement.blur());
    const y = Math.max(120, Math.min((await dockTop(p)) - 20, height - 240));
    await body.evaluate((e, t) => window.scrollTo({ top: e.getBoundingClientRect().top + scrollY - t, behavior: 'instant' }), y - 14);
    await sleep(150);
    const scroll = await scrollNow(p), box = await body.boundingBox();
    await p.mouse.move(box.x + 30, box.y + 14);
    await p.mouse.down();
    await sleep(PRESS_MS);
    await p.mouse.move(box.x + 180, box.y + 14, { steps: 6 });
    await sleep(80);
    await p.mouse.up();
    await sleep(200);
    const selected = await body.evaluate((e) => e.value.slice(e.selectionStart, e.selectionEnd));
    check(`${at}: dragging across words selects them`, selected.length > 5 && !selected.includes('\n') && Math.abs((await scrollNow(p)) - scroll) <= 1, `"${selected}" moved ${(await scrollNow(p)) - scroll}`);
    await b.context().close(); await p.context().close();
  }

  // Touch: the finger lifts before the focus arrives.
  const d = await newDraft('ana', { title: 'Synthetic touch', body: LONG });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, bypassCSP: true });
  await ctx.addCookies([cookie(PEOPLE.ana.token)]);
  const p = await open('ana', d, { ctx });
  const b = await open('ben', d);
  await says(p, 'Synthetic Ben is also editing this');
  const cdp = await ctx.newCDPSession(p);
  const target = p.locator('.editor-studio summary', { hasText: 'Key points' }).first();
  const missed = [];
  for (const [ms, cover] of [[60, 14], [PRESS_MS, 14], [PRESS_MS, 22]]) {
    await partlyUnder(p, target, cover);
    const box = await target.boundingBox(), y = (await dockTop(p)) - 5;
    const was = await target.evaluate((e) => e.parentElement.open), scroll = await scrollNow(p);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 60, y }] });
    await sleep(ms);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(300);
    if ((await target.evaluate((e) => e.parentElement.open)) === was || (await scrollNow(p)) !== scroll) missed.push(`${ms}ms ${cover}px: moved ${(await scrollNow(p)) - scroll}`);
  }
  check('touch: a tap on a partly covered button works and nothing moves', missed.length === 0, missed.join('; '));
  // After a press, focus moved somewhere else by a script (or a screen reader) is still brought clear.
  await p.locator('#f-title').click();
  await partlyUnder(p, target, 30);
  await p.locator('.editor-studio .ed-step h2').first().click();
  const before = await scrollNow(p);
  await target.evaluate((e) => e.focus({ preventScroll: true }));
  await sleep(200);
  check('after a press, focus moved to another covered control by a script is brought clear', (await scrollNow(p)) > before && (await target.evaluate((e) => e.getBoundingClientRect().bottom <= document.getElementById('ed-dock').getBoundingClientRect().top + 1)), `${before} -> ${await scrollNow(p)}`);
  await b.context().close(); await ctx.close();

  // A message arriving while the button is held down waits.
  const e = await newDraft('ana', { title: 'Synthetic arrival', body: LONG });
  const q = await open('ana', e, { width: 390, height: 780 });
  await q.locator('#f-title').fill('Synthetic mine');
  await save('ben', e, { title: 'Synthetic theirs' });
  const summary = q.locator('.editor-studio summary', { hasText: 'Key points' }).first();
  await summary.evaluate((el) => window.scrollTo({ top: el.getBoundingClientRect().top + scrollY - (innerHeight - 190), behavior: 'instant' }));
  await sleep(200);
  const box = await summary.boundingBox(), was = await scrollNow(q);
  await q.mouse.move(box.x + 60, box.y + 20);
  await q.mouse.down();
  await q.evaluate(() => document.getElementById('draft-form').requestSubmit());
  await q.locator('#conflict').waitFor({ state: 'visible' });
  await sleep(300);
  check('(the arriving message covers the held control completely)', await summary.evaluate((el) => el.getBoundingClientRect().top >= document.getElementById('ed-dock').getBoundingClientRect().top - 1));
  check('a message arriving during a press moves nothing', (await scrollNow(q)) === was, `${was} -> ${await scrollNow(q)}`);
  await q.mouse.up();
  await q.context().close();
  section('presses');
}

/** N2: only the app's own answer is proof of anything. */
async function proxies() {
  const statuses = [404, 403, 401, 409, 413, 429, 502, 503];
  const bodies = {
    'plain text': { contentType: 'text/plain', body: '404 page not found' },
    'an HTML page': { contentType: 'text/html', body: '<!doctype html><title>Attention Required</title><p>Blocked' },
    'an empty body': { body: '' },
  };
  const answers = [...statuses.flatMap((status) => Object.entries(bodies).map(([name, answer]) => [`${status} as ${name}`, { status, ...answer }])), ['a sign-in page with 200', { status: 200, contentType: 'text/html', body: '<!doctype html><title>Sign in</title>' }]];
  const d = await newDraft('ana', { title: 'Synthetic proxy' });
  const p = await open('ana', d);
  let answer = null, i = 0;
  await p.route('**/save', (route) => (answer ? route.fulfill(answer) : route.continue()));
  const wrong = [], stuckSaves = [];
  for (const [name, fake] of answers) {
    answer = fake;
    const title = `Synthetic proxy ${++i}`;
    await p.locator('#f-title').fill(title);
    await pressSave(p);
    const said = await until(async () => (await p.locator('#save-status').textContent()) === 'Could not save', 3000);
    if (!said || (await p.locator('#conflict').isVisible()) || (await p.locator('#signed-out').isVisible())) wrong.push(`${name}: ${await p.locator('#save-status').textContent()}`);
    answer = null;
    await pressSave(p);
    if (!(await until(() => row(d).title === title, 3000))) stuckSaves.push(name);
    if (wrong.length || stuckSaves.length) break;
  }
  check(`a save answered by something else is "Could not save", nothing more (${answers.length} answers)`, wrong.length === 0, wrong.join('; '));
  check('...and saving works again afterwards', stuckSaves.length === 0, stuckSaves.join('; '));
  answer = { status: 404, body: '404 page not found' };
  await p.locator('#f-title').fill('Synthetic left to autosave');
  await pressSave(p);
  await sleep(500);
  answer = null;
  check('...and autosave goes on by itself', await until(() => row(d).title === 'Synthetic left to autosave', 25000), row(d).title);
  await p.context().close();

  // The heartbeat.
  let beatAnswer = null;
  const ctx = await context(PEOPLE.ana.token);
  await ctx.route('**/presence', (route) => (beatAnswer ? route.fulfill(beatAnswer) : route.continue()));
  const q = await open('ana', d, { ctx });
  const b = await open('ben', d);
  await says(q, 'Synthetic Ben is also editing this');
  const acted = [];
  for (const [name, fake] of answers) {
    beatAnswer = fake;
    const n = q.beats.length;
    // Back-off grows, so each is nudged by coming back to the tab.
    await setHidden(q, false);
    await until(() => q.beats.length > n, 3000);
    await sleep(100);
    if (await q.locator('#signed-out').isVisible()) acted.push(name);
    if (q.beats.length === n) acted.push(`${name}: no heartbeat`);
  }
  check('a heartbeat answered by something else ends nothing', acted.length === 0, acted.join('; '));
  beatAnswer = null;
  await setHidden(q, false);
  check('...and the notice comes back', await says(q, 'Synthetic Ben is also editing this', 8000), await noteText(q));
  await b.context().close(); await ctx.close();
  section('proxy answers');
}

/** R1 to R4: buttons while someone else is signed in, a folded message, and refusals that pass. */
async function thirdRound() {
  const d = await newDraft('writer', { title: 'Synthetic noted round three' });
  await act('writer', d, 'submit');
  const anaToken = addSession(PEOPLE.ana.id);
  const ctx = await context(anaToken);
  let beatAnswer = null, posts = 0;
  await ctx.route('**/presence', (route) => (beatAnswer ? route.fulfill(beatAnswer) : route.continue()));
  const p = await open('ana', d, { ctx });
  p.on('request', (r) => { if (r.method() === 'POST' && /\/(changes|reject|schedule|publish)$/.test(r.url())) posts++; });
  const typeAll = () => p.evaluate(() => {
    const set = (el, value) => { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };
    set(document.getElementById('review-note-input'), 'Synthetic private note from Ana');
    set(document.querySelector('#reject-form textarea[name=note]'), 'Synthetic reason from Ana');
    set(document.querySelector('#schedule-form [name=publish_at]'), '2027-05-01T09:00');
  });
  await typeAll();
  await ctx.addCookies([cookie(PEOPLE.ben.token)]);
  const press = {
    'Request changes': () => p.evaluate(() => document.querySelector('[data-review-action=changes]').click()),
    Reject: () => p.evaluate(() => document.querySelector('#reject-form button[type=submit]').click()),
    Schedule: () => p.evaluate(() => document.querySelector('#schedule-form button[type=submit]').click()),
    Publish: () => p.evaluate(() => { const f = document.getElementById('publish-form'); f.requestSubmit(f.querySelector('button[type=submit]')); }),
  };
  const before = JSON.stringify(row(d));
  for (const [name, go] of Object.entries(press)) {
    await go();
    await sleep(600);
    check(`${name} under another sign-in: nothing is posted and what was typed is still there`, posts === 0 && JSON.stringify(row(d)) === before && new URL(p.url()).search === '' && (await p.inputValue('#review-note-input')) === 'Synthetic private note from Ana' && (await p.inputValue('#reject-form textarea')) === 'Synthetic reason from Ana', `${posts} ${p.url()}`);
  }
  const text = (await p.locator('#signed-out [data-msg-full] p').first().innerText()).replace(/\s+/g, ' ');
  check('the wording for another person', text === 'Someone else is signed in on this computer. Your changes are not saved, but they are still on this page. Open a new tab, sign them out and sign in as yourself. When you come back here, your changes will save.', text);
  check('and its link', (await p.locator('[data-sign-in-again]').textContent()) === 'Open my account page in a new tab');
  // Folded, a button still answers.
  await p.locator('#signed-out [data-msg-hide]').click();
  await press['Request changes']();
  check('pressing a button while folded unfolds the message', await until(() => p.locator('#signed-out [data-msg-full]').isVisible(), 3000));
  await p.locator('#signed-out [data-msg-hide]').click();
  await pressSave(p);
  check('so does Save', await until(() => p.locator('#signed-out [data-msg-full]').isVisible(), 3000));
  // Ana is back. A check that doesn't arrive posts nothing either.
  await ctx.addCookies([cookie(anaToken)]);
  await refocus(p);
  await until(() => p.locator('#signed-out').isHidden());
  check('back as herself, the message goes and the link wording is restored next time', await p.locator('#signed-out').isHidden());
  await typeAll();
  beatAnswer = { status: 502, body: 'Bad gateway' };
  await press['Request changes']();
  await sleep(700);
  check('with no answer to the check, the note is not posted away', posts === 0 && (await p.locator('#save-status').textContent()) === 'Could not save' && (await p.inputValue('#review-note-input')) === 'Synthetic private note from Ana', `${posts} ${await p.locator('#save-status').textContent()}`);
  beatAnswer = null;
  await p.evaluate(() => { const b = document.querySelector('[data-review-action=changes]'); b.click(); b.click(); });
  await p.waitForURL(/review_changes/);
  check('and as herself it is sent, once', posts === 1 && row(d).review_note === 'Synthetic private note from Ana', `${posts}`);
  await ctx.close();

  // R2 with a conflict.
  const e = await newDraft('ana', { title: 'Synthetic folded conflict' });
  const q = await open('ana', e);
  await q.locator('#f-title').fill('Synthetic mine');
  await save('ben', e, { title: 'Synthetic theirs' });
  await pressSave(q);
  await q.locator('#conflict').waitFor({ state: 'visible' });
  for (const [name, go] of [['Save', () => pressSave(q)], ['Publish', () => q.evaluate(() => { const f = document.getElementById('publish-form'); f.requestSubmit(f.querySelector('button[type=submit]')); })]]) {
    await q.locator('#conflict [data-msg-hide]').click();
    await go();
    check(`after a conflict, ${name} while folded unfolds the message`, await until(() => q.locator('[data-copy-unsaved]').isVisible(), 3000));
  }
  await q.context().close();

  // R3: refusals that pass by themselves are tried again.
  const cases = {
    'a 408': (route) => route.fulfill({ status: 408, json: { ok: false, error: 'Synthetic timeout.' } }),
    'a 429': (route) => route.fulfill({ status: 429, json: { ok: false, error: 'Synthetic too many requests.' } }),
    // The real server, sent a body it cannot read.
    'an unreadable form': (route) => route.continue({ headers: { ...route.request().headers(), 'content-type': 'multipart/form-data; boundary=synthetic-wrong' } }),
  };
  const pages = [];
  for (const [name, answer] of Object.entries(cases)) {
    const id = await newDraft('ana', { title: `Synthetic retry ${name}` });
    const page = await open('ana', id);
    let bad = true;
    await page.route('**/save', (route) => (bad ? answer(route) : route.continue()));
    await page.locator('#f-title').fill(`Synthetic retried after ${name}`);
    const response = page.waitForResponse((r) => r.url().endsWith('/save'));
    await pressSave(page);
    const got = await response;
    if (name === 'an unreadable form') check('(the server calls it unreadable and retryable)', got.status() === 400 && (await got.json()).retry === true);
    bad = false;
    pages.push({ name, id, page });
  }
  for (const x of pages) check(`after ${x.name}, autosave tries again`, await until(() => row(x.id).title === `Synthetic retried after ${x.name}`, 25000), row(x.id).title);
  for (const x of pages) await x.page.context().close();
  section('third round');
}

async function noJavaScript() {
  for (const width of [390, 1280]) {
    const d = await newDraft('ana', { title: `Synthetic plain ${width}` });
    const b = await open('ben', d, { width });
    const p = await open('ana', d, { width, js: false });
    await sleep(1500);
    check(`${width}: without JavaScript there is no heartbeat and nothing new to see`, p.beats.length === 0 && !(await p.locator('#conflict').isVisible()) && !(await p.locator('#signed-out').isVisible()) && !(await p.locator('#presence-note').isVisible()) && (await p.locator('#ed-dock').evaluate((e) => e.offsetHeight)) === 0);
    check(`${width}: and the other person is not told about them`, (await noteText(b)) === '');
    await p.locator('#f-title').fill(`Synthetic plain saved ${width}`);
    await Promise.all([p.waitForURL(/n=saved/), p.locator('#save-btn').isVisible().then((v) => p.locator(v ? '#save-btn' : '#mobile-save-btn').click())]);
    check(`${width}: and saving works as before`, row(d).title === `Synthetic plain saved ${width}`);
    await p.context().close(); await b.context().close();
  }
  check('no script errors', errors.length === 0, errors.join(' | '));
  section('no JavaScript');
}

// ================= (6) production intervals =================
async function production() {
  const d = await newDraft('ana', { title: 'Synthetic production timing' });
  const a = await open('ana', d);
  check('production: the page asks for a 20 second interval', (await a.locator('#ed-dock').getAttribute('data-beat')) === '20000');
  await sleep(1000);
  const ctx = await context(PEOPLE.ben.token);
  const joined = Date.now();
  const b = await open('ben', d, { ctx });
  check('production: the second person appears within 30 seconds', await says(a, 'Synthetic Ben is also editing this', 30000), await noteText(a));
  console.log(`   production: appeared after ${((Date.now() - joined) / 1000).toFixed(1)} s`);
  // Gone with no goodbye: the browser loses the network, then closes.
  await ctx.setOffline(true);
  const gone = Date.now();
  check('production: cleared within 90 seconds of leaving without a goodbye', await says(a, '', 90000), await noteText(a));
  console.log(`   production: cleared ${((Date.now() - gone) / 1000).toFixed(1)} s after the other browser went silent`);
  const times = a.beats.map((x) => x.at), gaps = times.slice(1).map((t, i) => t - times[i]);
  check('production: one request at a time, every 18 to 22 seconds', gaps.length >= 2 && gaps.every((g) => g > 17500 && g < 23500), gaps.join());
  await b.context().close(); await a.context().close();
  section('production intervals');
}

async function main() {
  pure();
  setup();
  await start(PORT, FAST);
  await heartbeat();
  await sessions();
  await conflicts();
  const playwright = findPlaywright();
  if (!playwright) return;
  const { chromium } = playwright;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  // ONLY=presses,proxies runs just those browser parts (for working on one of them).
  const only = process.env.ONLY?.split(',');
  for (const part of [presenceInBrowsers, signedOut, conflictsInBrowsers, finalRefusals, leaving, otherPerson, smallScreens, stillness, presses, proxies, thirdRound, noJavaScript]) {
    if (!only || only.includes(part.name)) await part();
  }
  if (!process.env.SKIP_SLOW && !only) {
    await stop();
    await start(PORT + 1);
    await production();
  }
}

try {
  await main();
} catch (err) {
  fails++;
  console.log('FAIL  the test stopped', err?.stack ?? err);
} finally {
  await browser?.close();
  await stop();
  db?.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
