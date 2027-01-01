#!/usr/bin/env node
// Issue #276: newsletter services. The BUILT server on a throwaway DATA_DIR with synthetic data only, and a local mock of
// the five services (mock-newsletter-services.mjs). No real service is ever asked and no real key is used.
// (1) the adapters alone, (2) the release before: upgrade, custom roles, and that release still running (OLD_ROOT=<its
// built checkout>), (3) the server: connecting, choosing, drafts, Constant Contact's sign-in, rights, (4) other accounts,
// half-done updates and things that change while a service is answering (a second server on PORT + 5), (5) a browser.
//   npm run build && node scripts/test-newsletter-services.mjs     # from the repo root; PORT (default 27100), MOCK_PORT
// SHOTS=<folder> saves screenshots. PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1, AXE_JS. ONLY=adapters,old,server,safety,browser
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { createMock, KEYS, OTHER_KEYS, SPARE_KEYS } from './mock-newsletter-services.mjs';
import { findPlaywright } from './test-browser.mjs';

// The adapters' request code is loaded on its own here; of the key store it uses only the redaction, stood in for.
const REDACT = 'data:text/javascript,export const redactSecrets = (t) => String(t);';
registerHooks({ resolve(spec, context, next) {
  if (spec === '../service-secrets' && context.parentURL?.endsWith('/newsletter-services/request.ts')) return { url: REDACT, shortCircuit: true };
  try { return next(spec, context); } catch (err) {
    if (spec.startsWith('.') && !/\.\w+$/.test(spec)) { try { return next(`${spec}.ts`, context); } catch { return next(`${spec}/index.ts`, context); } }
    throw err;
  }
} });
const { adapters } = await import('../src/lib/newsletter-services/index.ts');
const { ask, cut, testAddress } = await import('../src/lib/newsletter-services/request.ts');
const { ServiceProblem } = await import('../src/lib/newsletter-services/types.ts');
const { noMergeTags } = await import('../src/lib/newsletter-data.ts');

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 27100);
const MOCK_PORT = Number(process.env.MOCK_PORT || PORT + 1);
const BASE = `http://localhost:${PORT}`;
const OLD_ROOT = process.env.OLD_ROOT ? path.resolve(process.env.OLD_ROOT) : '';
const SHOTS = process.env.SHOTS || '';
const ONLY = (process.env.ONLY || 'adapters,old,server,safety,browser').split(',');
let dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-nlservices-'));
const made = [dataDir];
let passes = 0, fails = 0, server, second, browser;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIGRATIONS = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));
const mock = createMock();

const withDb = (fn, dir = dataDir) => { const d = openDatabase(dir); try { return fn(d); } finally { d.close(); } };
const q = (sql, ...a) => withDb((d) => d.prepare(sql).all(...a));
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => withDb((d) => d.prepare(sql).run(...a));
const sha = (b) => createHash('sha256').update(b).digest('hex');

async function start(dir = ROOT, extra = {}, port = PORT) {
  const it = spawn(process.execPath, [path.join(dir, 'dist/server/entry.mjs')], {
    cwd: dir,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir, SITE_URL: BASE, STORY_SYNC_TEST: '1', AUTH_SECRET: 'synthetic-nlservices-' + 's'.repeat(40), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', NO_PROXY: 'localhost,127.0.0.1', ...mock.env(MOCK_PORT), ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (port === PORT) server = it; else second = it;
  it.stdout.on('data', (d) => logs.push(String(d)));
  it.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { const r = await fetch(`http://localhost:${port}/admin/login`); await r.text(); if (r.status === 200) return; } catch { /* starting */ } await sleep(100); }
  throw new Error('the server did not start: ' + logs.join('').slice(-2000));
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const gone = new Promise((r) => server.once('exit', r));
  server.kill();
  await gone;
}
process.on('uncaughtException', (e) => { console.log(logs.join('').slice(-3000)); console.log(e.stack); server?.kill(); second?.kill(); process.exit(1); });

const PEOPLE = {};
function person(d, name, { admin = false, access = 'contributor', role = '', groups = [], fresh = true } = {}) {
  const now = Date.now();
  const id = Number(d.prepare("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)").run(`ns-${name}@synthetic.invalid`, `Synthetic ${name}`, admin ? 'admin' : 'editor', access, now, now, now).lastInsertRowid);
  if (role) d.prepare('UPDATE users SET role_id = ?, role_stamp = COALESCE(role_stamp, 0) + 1 WHERE id = ?').run(role, id);
  for (const g of groups) d.prepare('INSERT INTO user_groups (user_id, group_key) VALUES (?, ?)').run(id, g);
  const t = randomBytes(32).toString('base64url');
  d.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)').run(sha(t), id, now, now, now + 6 * 86400000, fresh ? now : 0);
  PEOPLE[name] = { id, cookie: `__Host-imc_session=${t}` };
}
async function req(who, method, url, fields, headers = {}) {
  const h = { ...headers };
  if (who) h.Cookie = [PEOPLE[who].cookie, h.Cookie].filter(Boolean).join('; ');
  if (method !== 'GET') h.Origin = BASE;
  let body;
  if (fields instanceof FormData) body = fields;
  else if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  const text = await res.text();
  return { status: res.status, loc: res.headers.get('location') ?? '', headers: res.headers, text };
}
const get = (url, who = null, headers) => req(who, 'GET', url, undefined, headers);
const feature = (...on) => run('INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1', JSON.stringify({ on }));

const PNG = (() => {
  const chunk = (type, data) => { const out = Buffer.alloc(data.length + 12); out.writeUInt32BE(data.length, 0); out.write(type, 4); data.copy(out, 8); out.writeUInt32BE(zlib.crc32(out.subarray(4, data.length + 8)) >>> 0, data.length + 8); return out; };
  const w = 320, h = 200, raw = Buffer.alloc((w * 3 + 1) * h, 90), head = Buffer.alloc(13);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
})();
function story(slug, title) {
  const now = Date.now();
  run("INSERT INTO stories (slug, title, dek, section, area, author, church, date, body, featured, draft, status, source, published_at, updated_at) VALUES (?, ?, 'A made-up summary.', 'news', 'churches', 'Synthetic Author', 'Synthetic Church', '2026-10-01', 'Made up.', 0, 0, 'live', 'editor', ?, ?)", slug, title, now, now);
  const id = one('SELECT id FROM stories WHERE slug = ?', slug).id;
  const hash = sha(PNG), rel = `stories/${slug}/${hash}.png`;
  fs.mkdirSync(path.join(dataDir, 'media', 'stories', slug), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'media', rel), PNG);
  run('INSERT INTO story_photos (story_id, position, kind, path, alt, sha256, bytes) VALUES (?, 0, ?, ?, ?, ?, ?)', id, 'lead', rel, 'A made-up photo', hash, PNG.length);
}

const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
/** A form as a browser without JavaScript would send it. `pick` finds it by a string its HTML holds. */
function formsOf(html) { return [...html.matchAll(/<form\b[\s\S]*?<\/form>/g)].map((m) => m[0]); }
function fieldsOf(form) {
  const out = new FormData();
  for (const m of form.matchAll(/<input\b((?:[^>"]|"[^"]*")*)>|<textarea\b((?:[^>"]|"[^"]*")*)>([\s\S]*?)<\/textarea>|<select\b((?:[^>"]|"[^"]*")*)>([\s\S]*?)<\/select>/g)) {
    const attrs = m[1] ?? m[2] ?? m[4];
    const name = /\bname="([^"]*)"/.exec(attrs)?.[1];
    if (!name) continue;
    if (m[2] !== undefined) out.append(name, unescape(m[3]));
    else if (m[4] !== undefined) {
      const options = [...m[5].matchAll(/<option\b((?:[^>"]|"[^"]*")*)>/g)].map((o) => o[1]);
      const chosen = options.find((o) => /\sselected/.test(o)) ?? options[0] ?? '';
      out.append(name, unescape(/value="([^"]*)"/.exec(chosen)?.[1] ?? ''));
    } else {
      const type = /\btype="([^"]*)"/.exec(attrs)?.[1] ?? 'text';
      if (type === 'file') continue;
      if ((type === 'checkbox' || type === 'radio') && !/\schecked/.test(attrs)) continue;
      out.append(name, unescape(/\bvalue="([^"]*)"/.exec(attrs)?.[1] ?? (type === 'checkbox' ? 'on' : '')));
    }
  }
  return out;
}
const builder = async (who, id, query = '') => (await get(`/admin/newsletters/${id}${query}`, who)).text;
async function post(who, id, action, changes = {}) {
  const form = fieldsOf(formsOf(await builder(who, id)).find((f) => f.includes('id="nl-form"')));
  form.set('do', action);
  for (const [k, v] of Object.entries(changes)) form.set(k, v);
  return req(who, 'POST', `/admin/newsletters/${id}`, form);
}
/** The confirm box of a draft, as it is on the page. */
function confirmForm(html, action = 'draft') {
  const form = formsOf(html).find((f) => f.includes('id="nl-draft"'));
  if (!form) return null;
  const out = fieldsOf(form);
  out.set('do', action);
  return out;
}
async function create(who, name, group = '') {
  const r = await req(who, 'POST', '/admin/newsletters', { name, group, page_user: String(PEOPLE[who].id) });
  return Number(/\/admin\/newsletters\/(\d+)/.exec(r.loc)?.[1] ?? 0);
}
/** An edition with a story and a subject, ready for a draft. */
async function ready(who, name, subject = 'Made-up news') {
  const id = await create(who, name);
  await post(who, id, 'add-story:synthetic-one', { subject, preview: 'A made-up preview' });
  return id;
}
/** Save, be asked, and say yes. */
async function makeDraft(who, id, { ask = 'draft-ask', action = 'draft', extra = {} } = {}) {
  const asked = await post(who, id, ask);
  const form = confirmForm(await builder(who, id, `?confirm=${ask === 'draft-ask' ? 'draft' : 'draft-update'}`), action);
  if (!form) return { asked, status: 0, text: '', loc: '' };
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  return { asked, form, ...(await req(who, 'POST', `/admin/newsletters/${id}`, form)) };
}
const record = (id) => one('SELECT * FROM newsletter_drafts WHERE edition_id = ?', id);

/** The services' own page: find a form holding all the given strings. */
async function screen(who, query = '') { return (await get(`/admin/newsletter-services${query}`, who)).text; }
async function connect(who, service, values) {
  const html = await screen(who);
  const form = fieldsOf(formsOf(html).find((f) => f.includes(`value="${service}"`) && f.includes('value="save"')));
  for (const [k, v] of Object.entries(values)) form.set(`field_${k}`, v);
  return req(who, 'POST', '/admin/newsletter-services', form);
}
/** Sign in to Constant Contact as far as its answer; `finish` brings that back to the site. */
const signIn = async (who = 'admin') => {
  const r = await req(who, 'POST', '/admin/newsletter-services', fieldsOf(formsOf(await screen(who)).find((f) => f.includes('value="cc-start"'))));
  const to = new URL((await fetch(r.loc, { redirect: 'manual' })).headers.get('location'));
  return { path: to.pathname + to.search, cookie: (r.headers.get('set-cookie') ?? '').split(';')[0] };
};
const finish = (b, who = 'admin') => get(b.path, who, { Cookie: b.cookie });
async function choose(who, place, service, audience, sender) {
  const html = await screen(who, `?for=${place || 'default'}&service=${service}`);
  const found = formsOf(html).find((f) => f.includes('value="choose"'));
  if (!found) return { status: 0, text: html, loc: '' };
  const form = fieldsOf(found);
  if (audience !== undefined) form.set('audience', audience);
  if (sender !== undefined) form.set('sender', sender);
  return req(who, 'POST', '/admin/newsletter-services', form);
}

const SERVICE = {
  mailchimp: { draft: 'mc', fields: { api_key: KEYS.mailchimp }, audience: 'list-a', sender: 'Synthetic News <news@example.invalid>', unsub: '*|UNSUB|*', live: [/\*\|UNSUB\|\*/g, /\*\|HTML:LIST_ADDRESS_HTML\|\*/g, /\*\|LIST:ADDRESS\|\*/g], subject: (d) => d.settings.subject_line, preview: (d) => d.settings.preview_text, html: (d) => d.html, text: (d) => d.text, name: (d) => d.settings.title, send: (d) => { d.status = 'sent'; }, create: /^POST \/campaigns$/ },
  brevo: { draft: 'brevo', fields: { api_key: KEYS.brevo, postal_address: '1 Made-up Road, Synthetic Town {{ x }}' }, audience: '7', sender: '3', unsub: '{{ unsubscribe }}', live: [/\{\{ unsubscribe \}\}/g], subject: (d) => d.subject, preview: (d) => d.previewText, html: (d) => d.htmlContent, text: () => '', name: (d) => d.name, send: (d) => { d.status = 'sent'; }, create: /^POST \/emailCampaigns$/ },
  kit: { draft: 'kit', fields: { api_key: KEYS.kit }, audience: 'tag-11', sender: 'hello@example.invalid', unsub: '{{ unsubscribe_url }}', live: [/\{\{ unsubscribe_url \}\}/g, /\{\{ address \}\}/g], subject: (d) => d.subject, preview: (d) => d.preview_text, html: (d) => d.content, text: () => '', name: (d) => d.description, send: (d) => { d.status = 'completed'; }, create: /^POST \/broadcasts$/ },
  resend_broadcasts: { draft: 'resend', fields: { api_key: KEYS.resend, from: 'Synthetic News <news@example.invalid>', postal_address: '1 Made-up Road, Synthetic Town' }, audience: 'seg-1', sender: 'news@example.invalid', unsub: '{{{RESEND_UNSUBSCRIBE_URL}}}', live: [/\{\{\{RESEND_UNSUBSCRIBE_URL\}\}\}/g], subject: (d) => d.subject, preview: (d) => d.preview_text, html: (d) => d.html, text: (d) => d.text, name: (d) => d.name, send: (d) => { d.status = 'sent'; }, create: /^POST \/broadcasts$/ },
  constantcontact: { draft: 'cc', fields: { client_id: KEYS.ccId, client_secret: KEYS.ccSecret }, audience: 'cc-list-1', sender: 'office@example.invalid', unsub: '', live: [/\[\[trackingImage\]\]/g], subject: (d) => d.activity.subject, preview: (d) => d.activity.preheader, html: (d) => d.activity.html_content, text: () => '', name: (d) => d.name, send: (d) => { d.current_status = 'Sent'; }, create: /^POST \/emails$/ },
};
const draftsOf = (id) => [...mock.state.drafts[SERVICE[id].draft].values()];
/** What a service would fill in: merge tags of any of the five. */
const LIVE = /\{\{|\{%|\{#|\{\$|\}\}|%\}|\*\||\|\*|\[\[|\]\]|%%|\[#|\$\{|<@/;
const TAGGED = 'Hello *|EMAIL|* {{ unsubscribe_url }} {% if %} [[name]] %%x%% ${y} <@z>';

// ================= 1. the adapters alone =================
async function adapterChecks() {
  section('the adapters');
  const bases = { mailchimp: 'mc', brevo: 'brevo', kit: 'kit', resend_broadcasts: 'resend', constantcontact: 'cc' };
  mock.state.cc.access.add('unit-token');
  const auth = { mailchimp: KEYS.mailchimp, brevo: KEYS.brevo, kit: KEYS.kit, resend_broadcasts: KEYS.resend, constantcontact: 'unit-token' };
  const problem = async (work) => { try { await work(); return null; } catch (err) { return err instanceof ServiceProblem ? err : null; } };
  for (const a of adapters()) {
    const target = { label: a.label, base: `http://127.0.0.1:${MOCK_PORT}/${bases[a.id]}`, allow: a.allow, headers: a.auth(auth[a.id]) };
    const c = { setting: (f) => ({ dc: 'us21', from_name: 'Synthetic Org', from: 'Synthetic News <news@example.invalid>', postal_address: '1 Made-up Road {{x}} <b>' })[f] ?? '', send: (spec) => ask(target, spec) };
    const before = mock.state.requests.length;
    await a.check(c);
    const audiences = await a.audiences(c), senders = await a.senders(c);
    check(`${a.id}: audiences and senders by name`, audiences.length > 0 && senders.length > 0 && audiences.every((x) => x.name && x.id) && senders.every((x) => x.email.includes('@')), JSON.stringify([audiences, senders]));
    const doc = { html: `<html><body><p><a href="{{unsubscribe_url}}">Unsubscribe</a></p><p>{{postal_address}}</p></body></html>`, text: 'Hi\nUnsubscribe: {{unsubscribe_url}}\n{{postal_address}}\n' };
    const filled = a.fill(doc, c);
    check(`${a.id}: the generator's markers are replaced`, !/\{\{unsubscribe_url\}\}|\{\{postal_address\}\}/.test(filled.html + filled.text), filled.html + filled.text);
    const mail = { ref: 'IMC-unit0001', name: 'Unit [IMC-unit0001]', subject: 'Unit subject', preview: 'p', ...filled, audience: audiences[0], sender: senders[0] };
    let id = '';
    const result = await a.create(c, mail, (got) => { id = got; });
    check(`${a.id}: a draft is made and reported`, !!id && result.id === id && /^https:\/\//.test(result.link), JSON.stringify(result));
    let went = 0;
    await a.update(c, id, { ...mail, subject: 'Unit subject 2' }, () => { went++; });
    check(`${a.id}: an update says when something was changed`, went === 1, String(went));
    const found = await a.find(c, 'IMC-unit0001');
    check(`${a.id}: it is found by its reference`, found?.id === id, JSON.stringify(found));
    check(`${a.id}: a missing draft is not found`, (await a.find(c, 'IMC-nothing')) === null);
    check(`${a.id}: updating one that is not there says so`, (await problem(() => a.update(c, '999999', mail, () => {})))?.kind === 'gone');
    // The same number in another account is another email: only a draft with our reference is ever written.
    const theirs = JSON.stringify(draftsOf(a.id));
    went = 0;
    check(`${a.id}: a draft without our reference is left alone`, (await problem(() => a.update(c, id, { ...mail, ref: 'IMC-elsewhere' }, () => { went++; })))?.kind === 'gone' && went === 0 && JSON.stringify(draftsOf(a.id)) === theirs);
    check(`${a.id}: the account is known, or said not to be`, a.id === 'resend_broadcasts' ? (await a.check(c)) === '' : /^[\w-]+$/.test(await a.check(c)));
    const steps = { mailchimp: [/^PUT /, /^PATCH /], constantcontact: [/^PUT /, /^PATCH /] }[a.id] ?? [/^(PUT|PATCH) /];
    const renamed = { ...mail, name: 'Unit two [IMC-unit0001]' };
    for (const [i, match] of steps.entries()) {
      went = 0;
      mock.fail({ service: bases[a.id], match, status: 400 });
      const no = await problem(() => a.update(c, id, renamed, () => { went++; }));
      check(`${a.id}: write ${i + 1} refused: ${i ? 'the one before it is reported' : 'nothing is reported'}`, no?.kind === 'refused' && went === (i ? 1 : 0), `${no?.kind} ${went}`);
    }
    for (const d of draftsOf(a.id)) SERVICE[a.id].send(d);
    check(`${a.id}: a sent one is never updated`, (await problem(() => a.update(c, id, mail, () => {})))?.kind === 'not_draft');
    const asked = mock.state.requests.slice(before).map((r) => r.line);
    check(`${a.id}: every path it asked for is on its allowlist`, asked.every((line) => a.allow.some((x) => x.test(line))), asked.filter((line) => !a.allow.some((x) => x.test(line))).join());
    const count = mock.state.requests.length;
    for (const spec of [{ method: 'POST', path: '/campaigns/x/actions/send' }, { method: 'POST', path: '/emailCampaigns/1/sendNow' }, { method: 'POST', path: '/broadcasts/1/send' }, { method: 'GET', path: '/lists/x/members' }, { method: 'POST', path: '/emails/activities/x/schedules' }, { method: 'GET', path: '/contacts' }, { method: 'DELETE', path: '/campaigns/x' }]) {
      const said = await problem(() => c.send(spec));
      check(`${a.id}: ${spec.method} ${spec.path} is refused before it leaves`, said?.kind === 'refused' && mock.state.requests.length === count);
    }
    check(`${a.id}: a wrong key is said`, (await problem(() => a.check({ ...c, send: (spec) => ask({ ...target, headers: a.auth('wrong-key-000-us21') }, spec) })))?.kind === 'auth');
    const rule = (extra) => mock.fail({ service: bases[a.id], match: /./, ...extra });
    let at = mock.state.requests.length;
    rule({ status: 429, headers: { 'Retry-After': '1' } });
    await a.check(c);
    check(`${a.id}: too many requests is tried once more`, mock.state.requests.length - at === 2);
    at = mock.state.requests.length;
    rule({ status: 429, times: 2, headers: { 'Retry-After': '1' } });
    check(`${a.id}: and then given up`, (await problem(() => a.check(c)))?.kind === 'refused' && mock.state.requests.length - at === 2);
    rule({ status: 500 });
    check(`${a.id}: a server failure is unclear`, (await problem(() => a.check(c)))?.kind === 'unknown');
    rule({ drop: true });
    check(`${a.id}: a broken connection is unclear`, (await problem(() => a.check(c)))?.kind === 'unknown');
    rule({ status: 302, headers: { Location: 'http://127.0.0.1:1/' } });
    check(`${a.id}: a redirect is not followed`, (await problem(() => a.check(c)))?.kind === 'unknown');
    rule({ status: 400, body: { title: 'No', detail: `bad ${auth[a.id]}` } });
    check(`${a.id}: a refusal is certain`, (await problem(() => a.check(c)))?.kind === 'refused');
    rule({ status: 200, body: { big: 'x'.repeat(3 * 1024 * 1024) } });
    check(`${a.id}: an answer too large is not taken`, (await problem(() => a.check(c)))?.kind === 'unknown');
  }
  {
    const cc = adapters().find((a) => a.id === 'constantcontact');
    const c = { setting: () => '', send: (spec) => ask({ label: 'Constant Contact', base: `http://127.0.0.1:${MOCK_PORT}/cc`, allow: cc.allow, headers: cc.auth('unit-token') }, spec) };
    const make = (id, name, current_status) => mock.state.drafts.cc.set(id, { campaign_id: id, name, current_status, activity: { campaign_activity_id: `${id}-main` } });
    make('cc-old', 'Ours [IMC-old00001]', 'Draft');
    make('cc-gone', 'Deleted [IMC-gone0001]', 'Removed');
    for (let i = 0; i < 120; i++) make(`cc-filler-${i}`, `Filler ${i}`, 'Draft');
    check('Constant Contact: a draft behind more than 50 others is found', (await cc.find(c, 'IMC-old00001'))?.id === 'cc-old');
    check('Constant Contact: a deleted one is not', (await cc.find(c, 'IMC-gone0001')) === null);
    const big = '<html><body>' + 'x'.repeat(160_000) + '{{unsubscribe_url}}</body></html>';
    const filled = cc.fill({ html: big + 'y'.repeat(300_000), text: '' }, c);
    check('Constant Contact: a large email is left for the service to judge, with a warning', filled.html.length > 400_000 && /KB\. Constant Contact may not take/.test(cc.sizeNote(filled.html)) && cc.sizeNote('x'.repeat(149_000)) === '');
    const mail = { ref: 'IMC-big00001', name: 'Big [IMC-big00001]', subject: 's', preview: 'p', html: big, text: '', audience: { id: 'cc-list-1', name: 'x' }, sender: { id: 'a@example.invalid', name: 'a', email: 'a@example.invalid' } };
    mock.fail({ service: 'cc', match: /^POST \/emails$/, status: 400, body: [{ error_message: 'html_content is not valid' }] });
    check('Constant Contact: a refusal of a large one says it may be the size', /156 KB.*remove some blocks/.test((await problem(() => cc.create(c, mail, () => {})))?.message));
    mock.fail({ service: 'cc', match: /^POST \/emails$/, status: 400, body: [{ error_message: 'subject is not valid' }] });
    check('Constant Contact: a refusal of a small one does not', !/KB/.test((await problem(() => cc.create(c, { ...mail, html: '<p>x</p>' }, () => {})))?.message));
    check('a name is cut between characters, never inside one', cut('😀'.repeat(70), 60) === '😀'.repeat(60));
  }
  check('nothing unexpected reached the mock', mock.state.problems.length === 0, mock.state.problems.join(' | ').slice(0, 500));
  check('Mailchimp: only a real data center becomes part of the address', !adapters()[0].base({ key: 'a'.repeat(32) + '-us21.evil.invalid' }) && !adapters()[0].base({ key: 'a'.repeat(32) + '-evil.invalid/x' }) && adapters()[0].base({ key: 'a'.repeat(32) + '-us6' }) === 'https://us6.api.mailchimp.com/3.0');
  check('test addresses are ignored in production and must be local or https', testAddress('X', 'https://real.invalid', { X: 'https://other.invalid', NODE_ENV: 'production' }) === 'https://real.invalid' && testAddress('X', 'r', { X: 'http://evil.invalid' }) === null && testAddress('X', 'r', { X: 'http://127.0.0.1:1/' }) === 'http://127.0.0.1:1');
  const dir = path.join(ROOT, 'src/lib/newsletter-services');
  const code = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')).join('\n');
  check('no adapter code names a send or schedule path', !/\/send(?!ers)|\/schedule|\/actions|scheduled_at|scheduledAt|schedules|\/members|\/subscribers|send_at:(?! null)/i.test(code), /.{20}(\/send(?!ers)|\/schedule|\/actions|scheduled_at|scheduledAt|schedules|\/members|\/subscribers|send_at:(?! null)).{20}/i.exec(code)?.[0]);
  check('the subject rule breaks every tag a service would fill', !/\{\{|\{%|\*\||\|\*|\[\[|\]\]|%%/.test(noMergeTags(TAGGED)));
  for (const m of Object.values(mock.state.drafts)) m.clear();
  mock.state.requests.length = 0;
}

// ================= 2. the release before =================
async function oldRelease() {
  section('the release before');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-nlservices-roles-'));
  made.push(dir);
  const d = openDatabase(dir);
  runMigrations(d, MIGRATIONS.filter((m) => m.name < '086'));
  const at = Date.now();
  const custom = (id, copy, without = '') => {
    d.prepare('INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES (?, ?, 0, 1, ?, ?)').run(id, id, at, at);
    if (copy) d.prepare('INSERT INTO role_permissions (role_id, permission, scope) SELECT ?, permission, scope FROM role_permissions WHERE role_id = ? AND permission <> ?').run(id, copy, without);
    d.prepare("INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES (?, 'people.manage', 'all')").run(id);
  };
  custom('lead-editor', 'editor');
  custom('lead-communicator', 'communicator');
  custom('nearly-editor', 'editor', 'media.manage');
  custom('small', '');
  for (const id of ['wide-communicator', 'chosen-since']) custom(id, 'communicator');
  d.exec("UPDATE roles SET updated_at = 1 WHERE id = 'wide-communicator'");
  d.exec("UPDATE role_permissions SET scope = 'all' WHERE role_id IN ('wide-communicator', 'chosen-since') AND scope = 'group' AND permission <> 'newsletter.edit'");
  runMigrations(d, MIGRATIONS);
  const scope = (role, p = 'newsletter.draft') => d.prepare('SELECT scope FROM role_permissions WHERE role_id = ? AND permission = ?').get(role, p)?.scope ?? '';
  check('the built-in roles are seeded', scope('admin') === 'all' && scope('editor') === 'all' && scope('communicator') === 'group' && !scope('contributor') && !scope('section'));
  check('custom roles that could give them get what they need', scope('lead-editor') === 'all' && scope('lead-communicator') === 'group', `${scope('lead-editor')} ${scope('lead-communicator')}`);
  check('a role with a communicator’s rights everywhere gets these everywhere', scope('wide-communicator') === 'all' && scope('wide-communicator', 'newsletter.edit') === 'all' && scope('lead-communicator', 'newsletter.edit') === 'group', `${scope('wide-communicator')} ${scope('wide-communicator', 'newsletter.edit')}`);
  check('what someone chose for a role since is left alone', scope('chosen-since', 'newsletter.edit') === 'group' && scope('chosen-since') === 'group', `${scope('chosen-since', 'newsletter.edit')} ${scope('chosen-since')}`);
  // It holds newsletter.edit everywhere and all of a communicator's rights, so it can go on giving that role.
  check('one that misses an editor’s right keeps what it could give', scope('nearly-editor') === 'all', scope('nearly-editor'));
  check('other custom roles get nothing', !scope('small') && !scope('small', 'newsletter.edit'));
  check('only administrators connect services', scope('admin', 'newsletter.connect') === 'all' && ['editor', 'communicator', 'lead-editor', 'lead-communicator', 'small'].every((r) => !scope(r, 'newsletter.connect')));
  d.close();

  if (!OLD_ROOT) { console.log('SKIP  the release before (set OLD_ROOT to its built checkout)'); return; }
  const keep = dataDir;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-nlservices-old-'));
  made.push(dataDir);
  try {
    await start(OLD_ROOT);
    withDb((db) => { person(db, 'oldadmin', { admin: true, access: 'full' }); });
    story('synthetic-old', 'Made in the release before');
    await stop();
    await start();
    feature('newsletters');
    await sleep(1200);
    check('the old database is upgraded', !!one("SELECT 1 FROM schema_migrations WHERE name = '086_newsletter_services.sql'"));
    check('nothing is connected or changed by the upgrade', one('SELECT COUNT(*) AS n FROM newsletter_targets').n === 0 && one("SELECT COUNT(*) AS n FROM service_secrets WHERE service IN ('mailchimp','brevo','kit','constantcontact','resend_broadcasts')").n === 0);
    check('the screen opens with nothing connected', (await screen('oldadmin')).includes('Connect a service below'));
    await connect('oldadmin', 'mailchimp', SERVICE.mailchimp.fields);
    await choose('oldadmin', '', 'mailchimp', 'list-a', SERVICE.mailchimp.sender);
    const e = await create('oldadmin', 'Upgraded');
    await post('oldadmin', e, 'add-story:synthetic-old', { subject: 'Made-up' });
    const sent = await makeDraft('oldadmin', e);
    check('a draft is made on the upgraded database', sent.status === 303 && record(e)?.state === 'made', `${sent.status}`);
    await stop();
    await start(OLD_ROOT);
    check('the release before still starts on the upgraded database', (await get('/admin', 'oldadmin')).status === 200 && (await get('/stories/synthetic-old/')).status === 200);
    check('and still writes to it', (await req('oldadmin', 'POST', '/api/admin/drafts/new', {})).status === 303);
    check('its connections screen still opens', (await get('/admin/services', 'oldadmin')).status === 200);
    check('the drafts and keys are kept for the newer release', one('SELECT COUNT(*) AS n FROM newsletter_drafts').n === 1 && one("SELECT COUNT(*) AS n FROM service_secrets WHERE service = 'mailchimp'").n === 1);
    await stop();
  } finally {
    await stop();
    dataDir = keep;
    for (const m of Object.values(mock.state.drafts)) m.clear();
    mock.state.requests.length = 0;
  }
}

// ================= 3. the server =================
function people() {
  withDb((d) => {
    d.prepare("INSERT INTO site_groups (key, name, position) VALUES ('north', 'Synthetic North', 1), ('south', 'Synthetic South', 2)").run();
    person(d, 'admin', { admin: true, access: 'full' });
    person(d, 'stale', { admin: true, access: 'full', fresh: false });
    person(d, 'editor', { access: 'full' });
    person(d, 'north', { role: 'communicator', groups: ['north'] });
    person(d, 'writer');
    d.prepare("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('maker', 'maker', 0, 1, 1, 1)").run();
    d.prepare("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('maker', 'newsletter.edit', 'all')").run();
    person(d, 'maker', { role: 'maker' });
  });
  story('synthetic-one', 'A made-up picnic');
}
const audit = (action) => q('SELECT * FROM audit_log WHERE action = ?', action);

async function serverChecks() {
  section('connecting');
  await start();
  people();
  check('with newsletters off the screen is not there', (await get('/admin/newsletter-services', 'admin')).status === 404);
  feature('newsletters', 'groups');
  await sleep(1200);
  check('the administrator opens it', (await get('/admin/newsletter-services', 'admin')).status === 200);
  for (const who of ['editor', 'north', 'writer', 'maker']) check(`${who} is refused the screen`, (await get('/admin/newsletter-services', who)).status === 403);
  const out = await get('/admin/newsletter-services');
  check('nobody signed out reaches it', [302, 303].includes(out.status) && out.loc.includes('/admin/login'), `${out.status} ${out.loc}`);
  const bad = await connect('admin', 'mailchimp', { api_key: 'not-a-key' });
  check('a key in the wrong shape is refused', bad.status === 400 && bad.text.includes('data center') && !bad.text.includes('not-a-key'), `${bad.status}`);
  const stale = await connect('stale', 'mailchimp', SERVICE.mailchimp.fields);
  check('saving a key needs a fresh second step', stale.status !== 303 && !one("SELECT 1 FROM service_secrets WHERE service = 'mailchimp'"), `${stale.status}`);
  const saved = await connect('admin', 'mailchimp', SERVICE.mailchimp.fields);
  check('the key is saved', saved.status === 303 && saved.loc.includes('n=saved'), `${saved.status}`);
  const after = await screen('admin');
  check('and never shown again', !after.includes(KEYS.mailchimp) && !after.includes('syntheticmailchimpkey'));
  const db = () => fs.readdirSync(dataDir).filter((f) => f.startsWith('imconnected.db') || /\.db(-wal)?$/.test(f)).map((f) => fs.readFileSync(path.join(dataDir, f)).toString('latin1')).join('');
  check('nor kept in the clear', db().length > 0 && !db().includes('syntheticmailchimpkey'));
  check('the audit entry names fields only', audit('service.update').some((r) => r.target === 'service:mailchimp' && !String(r.detail).includes('synthetic')));
  check('it is not on the email connections screen', !(await get('/admin/services', 'admin')).text.includes('Mailchimp'));
  const forged = await req('admin', 'POST', '/admin/services', { action: 'save', service: 'mailchimp', version: '1', page_user: String(PEOPLE.admin.id), field_api_key: KEYS.mailchimp });
  check('nor saved from there', forged.status === 400);
  for (const [id, s] of Object.entries(SERVICE)) if (id !== 'mailchimp') check(`${id}: saved`, (await connect('admin', id, s.fields)).status === 303);
  const testKey = fieldsOf(formsOf(await screen('admin')).find((f) => f.includes('value="check"') && f.includes('value="mailchimp"')));
  const worked = await req('admin', 'POST', '/admin/newsletter-services', testKey);
  check('check the connection says it works', worked.status === 200 && worked.text.includes('The connection works'), `${worked.status}`);
  mock.fail({ service: 'mc', match: /^GET \/$/, status: 401, body: { detail: `no ${KEYS.mailchimp}` } });
  const refused = await req('admin', 'POST', '/admin/newsletter-services', testKey);
  check('a refused key is said without repeating it', refused.text.includes('did not accept the key') && !refused.text.includes(KEYS.mailchimp));
  check('the reasons for no Amazon, Microsoft or Google are on the screen', after.includes('Amazon SES, Microsoft 365 and Google') && after.includes('Copy the HTML'));

  section('signing in to Constant Contact');
  const startForm = async (who) => fieldsOf(formsOf(await screen(who)).find((f) => f.includes('value="cc-start"')));
  const begin = async (who) => {
    const r = await req(who, 'POST', '/admin/newsletter-services', await startForm(who));
    const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
    return { r, cookie, url: r.loc };
  };
  const back = async (url) => { const res = await fetch(url, { redirect: 'manual' }); const to = new URL(res.headers.get('location')); return to.pathname + to.search; };
  check('the redirect address is shown', (await screen('admin')).includes(`${BASE}/admin/newsletter-services/constant-contact/callback`));
  check('starting needs a fresh second step', !(await req('stale', 'POST', '/admin/newsletter-services', await startForm('stale'))).loc.includes('ccauth'));
  const first = await begin('admin');
  check('starting goes to Constant Contact with a state and a cookie', first.r.status === 303 && first.url.includes('/ccauth/authorize') && first.url.includes('state=') && first.cookie.startsWith('__Host-imc_nlcc=') && first.url.includes('offline_access'), `${first.r.status} ${first.url}`);
  const path1 = await back(first.url);
  const noCookie = await get(path1, 'admin');
  check('without the cookie nothing is connected', noCookie.status === 400 && !mock.state.cc.tokenCalls.length);
  const otherSession = await get(path1, 'stale', { Cookie: first.cookie });
  check('another person can’t finish it', otherSession.status === 400 && !mock.state.cc.tokenCalls.length);
  const wrongState = await get(path1.replace(/state=[^&]+/, 'state=wrong'), 'admin', { Cookie: first.cookie });
  check('a wrong state is refused', wrongState.status === 400 && !mock.state.cc.tokenCalls.length);
  const second = await begin('admin');
  const done = await get(await back(second.url), 'admin', { Cookie: second.cookie });
  check('the callback connects', done.status === 303 && done.loc.includes('n=cc'), `${done.status} ${done.text.slice(0, 300)}`);
  check('the tokens are not kept in the clear', !db().includes('synthetic-access-1') && !db().includes('synthetic-refresh-1'));
  const shown = await screen('admin');
  check('nor shown', !shown.includes('synthetic-access') && !shown.includes('synthetic-refresh') && shown.includes('Sign in to Constant Contact again'));
  check('connecting is audited', audit('service.update').some((r) => r.target === 'service:constantcontact' && String(r.detail).includes('sign-in')));
  const ccCheck = async () => req('admin', 'POST', '/admin/newsletter-services', fieldsOf(formsOf(await screen('admin')).find((f) => f.includes('value="check"') && f.includes('value="constantcontact"'))));
  const form = fieldsOf(formsOf(shown).find((f) => f.includes('value="check"') && f.includes('value="constantcontact"')));
  const renews = () => mock.state.cc.tokenCalls.filter((c) => c === 'refresh_token').length;
  await ccCheck();
  check('a good access token is used as it is', renews() === 0);
  // The service ends it early: it is renewed once and the request made again.
  mock.state.cc.access.clear();
  mock.state.cc.tokenDelay = 400;
  const both = await Promise.all([req('admin', 'POST', '/admin/newsletter-services', form), req('admin', 'POST', '/admin/newsletter-services', form)]);
  check('two at once renew it once', renews() === 1 && both.every((r) => r.text.includes('The connection works')), `${renews()} ${both.map((r) => r.status)}`);
  mock.state.cc.tokenDelay = 0;
  mock.state.cc.access.clear();
  check('the new refresh token was saved and is used next', (await ccCheck()).text.includes('The connection works') && renews() === 2);
  mock.state.cc.access.clear(); mock.state.cc.refresh.clear();
  const ended = await ccCheck();
  check('a refused refresh token is said, and dropped', ended.text.includes('Connect it again') && (await screen('admin')).includes('Connect to Constant Contact'), ended.text.match(/role="alert"[^>]*>[^<]*/)?.[0]);
  const third = await begin('admin');
  await get(await back(third.url), 'admin', { Cookie: third.cookie });
  check('connecting again works', (await ccCheck()).text.includes('The connection works'));

  section('choosing');
  const pick = await screen('admin', '?for=default&service=mailchimp');
  check('audiences and senders by name, escaped', pick.includes('Synthetic readers') && pick.includes('Synthetic &lt;b&gt;friends&lt;/b&gt;') && !pick.includes('<b>friends') && pick.includes('news@example.invalid'));
  const wrong = await choose('admin', '', 'mailchimp', 'nope', SERVICE.mailchimp.sender);
  check('an audience that is not there is refused', wrong.status === 400 && !one('SELECT 1 FROM newsletter_targets'), `${wrong.status}`);
  const chosen = await choose('admin', '', 'mailchimp', 'list-a', SERVICE.mailchimp.sender);
  check('the default is saved', chosen.status === 303 && one("SELECT audience_name FROM newsletter_targets WHERE group_key = ''")?.audience_name === 'Synthetic readers');
  check('its audit entry holds no names', audit('newsletter.target_save').length === 1 && !/readers|news@/.test(String(audit('newsletter.target_save')[0].detail)));
  const staleForm = fieldsOf(formsOf(await screen('admin', '?for=default')).find((f) => f.includes('value="choose"')));
  await choose('admin', '', 'mailchimp', 'list-b', SERVICE.mailchimp.sender);
  const late = await req('admin', 'POST', '/admin/newsletter-services', staleForm);
  check('a choice changed meanwhile is not overwritten', late.status === 409 && one("SELECT audience_id FROM newsletter_targets WHERE group_key = ''").audience_id === 'list-b', `${late.status} ${staleForm.get('audience')} ${staleForm.get('version')} ${late.text.match(/role="alert"[\s\S]{0,200}/)?.[0]}`);
  await choose('admin', '', 'mailchimp', 'list-a', SERVICE.mailchimp.sender);
  check('a group gets its own choice', (await choose('admin', 'north', 'brevo', '7', '3')).status === 303 && one("SELECT service FROM newsletter_targets WHERE group_key = 'north'")?.service === 'brevo');
  check('the list says who uses what', /Synthetic North[\s\S]*Brevo, to Synthetic list/.test(await screen('admin')) && (await screen('admin')).includes('Uses the default.'));
  const audiences = mock.state.mc.audiences;
  mock.state.mc.audiences = audiences.filter((a) => a.id !== 'list-a');
  const goneScreen = await screen('admin', '?for=default');
  check('a vanished audience is said and not replaced', goneScreen.includes('“Synthetic readers” is not there any more') && !/<option value="list-b" selected/.test(goneScreen) && one("SELECT audience_id FROM newsletter_targets WHERE group_key = ''").audience_id === 'list-a');
  const lost = await ready('editor', 'Lost audience');
  const lostTry = await makeDraft('editor', lost);
  check('and no draft is made for it', lostTry.status === 409 && lostTry.text.includes('not in Mailchimp any more') && !record(lost) && draftsOf('mailchimp').length === 0, `${lostTry.status}`);
  mock.state.mc.audiences = audiences;

  section('drafts, one service at a time');
  for (const [id, s] of Object.entries(SERVICE)) {
    for (const m of Object.values(mock.state.drafts)) m.clear();
    const chose = await choose('admin', '', id, s.audience, s.sender);
    check(`${id}: chosen`, chose.status === 303, `${chose.status} ${chose.text.match(/role="alert"[\s\S]{0,200}/)?.[0]}`);
    const e = await ready('editor', `Edition ${id}`, TAGGED);
    const page = await builder('editor', e);
    check(`${id}: the Send tab offers it`, page.includes('value="draft-ask"') && page.includes('Nothing is sent from here'));
    const asked = await post('editor', e, 'draft-ask');
    check(`${id}: asking saves first, then asks`, asked.status === 303 && asked.loc.endsWith('?confirm=draft') && draftsOf(id).length === 0, `${asked.status} ${asked.loc}`);
    const ask1 = await builder('editor', e, '?confirm=draft');
    check(`${id}: the audience and sender are named`, ask1.includes(`<dd>${one("SELECT audience_name FROM newsletter_targets WHERE group_key = ''").audience_name}</dd>`) && ask1.includes('pictures will not show'));
    const yes = confirmForm(ask1);
    const sent = await req('editor', 'POST', `/admin/newsletters/${e}`, yes);
    check(`${id}: the draft is made`, sent.status === 303 && sent.loc.endsWith('?n=drafted') && draftsOf(id).length === 1 && record(e).state === 'made', `${sent.status} ${sent.text.match(/role="alert"[\s\S]{0,200}/)?.[0]}`);
    const d = draftsOf(id)[0];
    const html = s.html(d), text = s.text(d);
    const without = (x) => s.live.reduce((y, re) => y.replace(re, ''), id === 'constantcontact' ? x : x.replace(/\$\{|<@|\[#/g, ''));
    check(`${id}: the only live tags are the service's own`, !LIVE.test(without(html.replace(/<style>[\s\S]*?<\/style>/g, ''))) && !LIVE.test(without(text)), LIVE.exec(without(html.replace(/<style>[\s\S]*?<\/style>/g, '')))?.input.slice(Math.max(0, LIVE.exec(without(html.replace(/<style>[\s\S]*?<\/style>/g, '')))?.index - 60), LIVE.exec(without(html.replace(/<style>[\s\S]*?<\/style>/g, '')))?.index + 60));
    const own = (x) => (id === 'constantcontact' ? x : x.replace(/\$\{|<@|\[#/g, ''));
    check(`${id}: subject and preview hold no live tag`, !LIVE.test(own(s.subject(d))) && !LIVE.test(own(s.preview(d))) && s.subject(d).includes('Hello'), s.subject(d));
    check(`${id}: it has its unsubscribe link`, id === 'constantcontact' ? !/href="\{\{unsubscribe_url\}\}"|>Unsubscribe</.test(html) && html.includes('[[trackingImage]]') : html.includes(`href="${s.unsub}"`) && !html.includes('{{unsubscribe_url}}'));
    check(`${id}: pictures are absolute addresses`, /<img[^>]*src="http:\/\/localhost:\d+\/media\/newsletters\//.test(html));
    check(`${id}: named after the edition and its reference`, s.name(d).startsWith(`Edition ${id} [IMC-`) && s.name(d).includes(record(e).ref));
    check(`${id}: its pictures are kept`, one('SELECT COUNT(*) AS n FROM newsletter_edition_pictures WHERE edition_id = ? AND kept = 1', e).n > 0);
    const shownMade = await builder('editor', e, '?n=drafted');
    check(`${id}: the page says who made it and links to it`, shownMade.includes('Draft created') && shownMade.includes('Synthetic editor') && /href="https:\/\/[^"]+"[^>]*>Open it in [^<]+ to check and send/.test(shownMade));
    const again = await req('editor', 'POST', `/admin/newsletters/${e}`, yes);
    check(`${id}: the same answer sent twice makes no second draft`, again.status === 409 && draftsOf(id).length === 1, `${again.status}`);
    await post('editor', e, 'save', { subject: 'A changed made-up subject' });
    check(`${id}: a change since is said`, (await builder('editor', e)).includes('saved again since'));
    const up = await makeDraft('editor', e, { ask: 'draft-ask-update', action: 'draft-update' });
    check(`${id}: the same draft is updated`, up.status === 303 && up.loc.endsWith('?n=redrafted') && draftsOf(id).length === 1 && s.subject(draftsOf(id)[0]) === 'A changed made-up subject', `${up.status} ${up.text.match(/role="alert"[\s\S]{0,200}/)?.[0]}`);
    const fresh = await makeDraft('editor', e);
    check(`${id}: a new one can be made on purpose`, fresh.status === 303 && draftsOf(id).length === 2, `${fresh.status}`);
    const audits = [...audit('newsletter.draft_create'), ...audit('newsletter.draft_update')].filter((r) => r.target === `newsletter:${e}`);
    check(`${id}: audited with ids and the service only`, audits.length === 3 && audits.every((r) => r.detail === JSON.stringify({ service: id })), JSON.stringify(audits.map((r) => r.detail)));
    for (const x of draftsOf(id)) s.send(x);
    const sentAlready = await makeDraft('editor', e, { ask: 'draft-ask-update', action: 'draft-update' });
    check(`${id}: a draft already sent is left alone`, sentAlready.status === 409 && sentAlready.text.includes('not a draft') && record(e).state === 'closed', `${sentAlready.status}`);
    check(`${id}: then only a new one is offered`, !(await builder('editor', e)).includes('draft-ask-update') && (await builder('editor', e)).includes('value="draft-ask"'));

    // An unclear answer: the service did make it, and the answer was lost.
    const service = { mailchimp: 'mc', brevo: 'brevo', kit: 'kit', resend_broadcasts: 'resend', constantcontact: 'cc' }[id];
    for (const m of Object.values(mock.state.drafts)) m.clear();
    const u = await ready('editor', `Unclear ${id}`);
    mock.fail({ service, match: s.create, drop: true, after: true });
    const unclear = await makeDraft('editor', u);
    check(`${id}: an unclear answer is looked up, not tried again`, unclear.status === 502 && draftsOf(id).length === 1 && record(u).state === 'partial' && !!record(u).remote_id, `${unclear.status} ${record(u)?.state} ${draftsOf(id).length}`);
    const finish = await makeDraft('editor', u, { ask: 'draft-ask-update', action: 'draft-update' });
    check(`${id}: and can then be finished`, finish.status === 303 && record(u).state === 'made' && draftsOf(id).length === 1, `${finish.status} ${finish.text.match(/role="alert"[\s\S]{0,200}/)?.[0]}`);
    const w = await ready('editor', `Lost ${id}`);
    mock.fail({ service, match: s.create, drop: true });
    const nothing = await makeDraft('editor', w);
    check(`${id}: when it can’t be found it says it may exist`, nothing.status === 502 && nothing.text.includes('may or may not') && record(w).state === 'unknown', `${nothing.status}`);
    const look = fieldsOf(formsOf(await builder('editor', w)).find((f) => f.includes('id="nl-look"')));
    look.set('do', 'draft-look');
    check(`${id}: looking again finds nothing`, (await req('editor', 'POST', `/admin/newsletters/${w}`, look)).text.includes('No draft with this edition’s reference'));
    const unsure = confirmForm(await builder('editor', w, '?confirm=draft'));
    unsure.delete('sure');
    const before = draftsOf(id).length;
    check(`${id}: a new one needs the person to say they looked`, (await req('editor', 'POST', `/admin/newsletters/${w}`, unsure)).status === 400 && draftsOf(id).length === before);
    unsure.set('sure', 'yes');
    check(`${id}: and is then made`, (await req('editor', 'POST', `/admin/newsletters/${w}`, unsure)).status === 303 && draftsOf(id).length === before + 1);
    mock.fail({ service, match: s.create, status: 429, times: 2, headers: { 'Retry-After': '1' } });
    const busy = await ready('editor', `Busy ${id}`);
    const r = await makeDraft('editor', busy);
    check(`${id}: a busy service makes nothing and is said`, r.status === 400 && r.text.includes('too many requests') && !record(busy), `${r.status}`);
  }
  check('the mock saw only the documented shapes', mock.state.problems.length === 0, mock.state.problems.join(' | ').slice(0, 600));
  const lines = mock.state.requests.filter((r) => r.service !== 'ccauth');
  check('no send, schedule or subscriber path was ever asked', !lines.some((r) => /send(?!ers|ing)|schedule|actions|members|subscribers|\/contacts(?!\/lists)/i.test(r.path)), lines.map((r) => r.line).filter((l) => /send|schedule/i.test(l)).join());
  check('no request set a time to send', !lines.some((r) => r.body && (r.body.send_at || r.body.scheduled_at || r.body.scheduledAt || r.body.send)));

  section('what must be right first, and rights');
  await choose('admin', '', 'mailchimp', 'list-a', SERVICE.mailchimp.sender);
  for (const m of Object.values(mock.state.drafts)) m.clear();
  const empty = await create('editor', 'No subject');
  await post('editor', empty, 'draft-ask');
  const must = await builder('editor', empty, '?confirm=draft');
  check('an edition with things to put right is not offered the button', must.includes('Put these right first') && !must.includes('value="draft"'));
  const forced = await req('editor', 'POST', `/admin/newsletters/${empty}`, { do: 'draft', page_user: String(PEOPLE.editor.id), version: String(one('SELECT version FROM newsletter_editions WHERE id = ?', empty).version), seen: '' });
  check('nor made if posted', forced.status === 400 && !draftsOf('mailchimp').length, `${forced.status}`);
  const mine = await ready('editor', 'Editor edition');
  const old = confirmForm((await post('editor', mine, 'draft-ask'), await builder('editor', mine, '?confirm=draft')));
  await post('editor', mine, 'save', { subject: 'Saved again' });
  check('an answer to an older save makes nothing', (await req('editor', 'POST', `/admin/newsletters/${mine}`, old)).status === 409 && !record(mine));
  check('another person’s page is refused', (await req('editor', 'POST', `/admin/newsletters/${mine}`, { do: 'draft', page_user: String(PEOPLE.admin.id), version: '1', seen: '' })).status === 409);
  const theirs = await create('north', 'North edition', 'north');
  await post('north', theirs, 'add-story:synthetic-one', { subject: 'North news' });
  const northMade = await makeDraft('north', theirs);
  check('a communicator drafts their own group’s edition with its choice', northMade.status === 303 && draftsOf('brevo').length === 1, `${northMade.status}`);
  const reach = { do: 'draft', page_user: String(PEOPLE.north.id), version: String(one('SELECT version FROM newsletter_editions WHERE id = ?', mine).version), seen: '' };
  check('but not another’s', (await req('north', 'POST', `/admin/newsletters/${mine}`, reach)).status === 404 && !record(mine));
  const m = await ready('maker', 'Maker edition');
  check('someone who only builds sees no draft button', !(await builder('maker', m)).includes('draft-ask'));
  const tried = await req('maker', 'POST', `/admin/newsletters/${m}`, { do: 'draft', page_user: String(PEOPLE.maker.id), version: String(one('SELECT version FROM newsletter_editions WHERE id = ?', m).version), seen: '' });
  check('and can’t post one', tried.status === 403 && !record(m), `${tried.status}`);
  check('a writer can’t reach the builder', [403, 404].includes((await get(`/admin/newsletters/${mine}`, 'writer')).status));

  section('removing');
  const rm = fieldsOf(formsOf(await screen('admin')).find((f) => f.includes('value="remove"') && f.includes('value="mailchimp"')));
  rm.set('confirm', 'yes');
  const gone = await req('admin', 'POST', '/admin/newsletter-services', rm);
  check('disconnecting removes the key', gone.status === 303 && /id="nls-mailchimp"[\s\S]{0,400}>Not set</.test(await screen('admin')), `${gone.status}`);
  const orphan = await builder('editor', mine);
  check('the builder then says it is not connected', orphan.includes('Mailchimp is not connected any more') && !orphan.includes('value="draft-ask"'));
  const off = fieldsOf(formsOf(await screen('admin')).find((f) => f.includes('value="unchoose"') && !f.includes('value="north"')));
  check('the choice can be removed', (await req('admin', 'POST', '/admin/newsletter-services', off)).status === 303 && !one("SELECT 1 FROM newsletter_targets WHERE group_key = ''"));
  check('the copy buttons are still there', orphan.includes('data-copy="html"'));
  const said = logs.join('');
  check('no key or token is in the log', ![...Object.values(KEYS).filter((k) => k !== KEYS.ccId), 'synthetic-access-', 'synthetic-refresh-'].some((k) => said.includes(k)));
  const everything = q('SELECT detail FROM audit_log').map((r) => String(r.detail)).join();
  check('no key, address, list name or subject is in the audit log', !/synthetic-[a-z]+-key|@example\.invalid|Synthetic readers|made-up subject/i.test(everything.replace(/@synthetic\.invalid/g, '')), everything.match(/.{40}(@example\.invalid|Synthetic readers).{20}/)?.[0]);
}

// ================= 4. other accounts, half-done work, and what changes meanwhile =================
async function safetyChecks() {
  if (!server || server.exitCode !== null || server.signalCode !== null) await start();
  if (!PEOPLE.admin) { people(); feature('newsletters', 'groups'); await sleep(1200); }
  const clear = () => {
    for (const m of [...Object.values(mock.state.drafts), ...Object.values(mock.state.other.drafts)]) m.clear();
    mock.state.rules.length = 0; mock.state.delays.length = 0; mock.state.requests.length = 0;
  };
  const target = (g = '') => one('SELECT * FROM newsletter_targets WHERE group_key = ?', g);
  const alert = (r) => r.text.match(/role="alert"[\s\S]{0,400}/)?.[0]?.replace(/<[^>]+>/g, ' ');
  const say = (r) => `${r.status} ${r.loc} ${alert(r) ?? ''}`;
  const writes = () => mock.state.requests.filter((r) => r.method !== 'GET' && r.service !== 'ccauth').length;
  const send = (who, id, form) => req(who, 'POST', `/admin/newsletters/${id}`, form);
  const ask = async (who, id, update = false) => { await post(who, id, update ? 'draft-ask-update' : 'draft-ask'); return confirmForm(await builder(who, id, `?confirm=draft${update ? '-update' : ''}`), update ? 'draft-update' : 'draft'); };
  /** Start something, change something else once the service is being asked, then let it finish. */
  const meanwhile = async (service, match, start, change, ms = 1500) => {
    mock.slow({ service, match, ms });
    const n = mock.state.requests.length;
    const going = start();
    for (let i = 0; i < 100 && !mock.state.requests.slice(n).some((r) => r.service === service && match.test(r.line)); i++) await sleep(20);
    await change();
    return going;
  };
  const remove = async (service, who = 'admin') => {
    const f = formsOf(await screen(who)).find((x) => x.includes('value="remove"') && x.includes(`value="${service}"`));
    if (!f) return { status: 0, text: '', loc: '' };
    const form = fieldsOf(f); form.set('confirm', 'yes');
    return req(who, 'POST', '/admin/newsletter-services', form);
  };
  const checkForm = async (service) => fieldsOf(formsOf(await screen('admin')).find((f) => f.includes('value="check"') && f.includes(`value="${service}"`)));
  const mocks = { mailchimp: 'mc', brevo: 'brevo', kit: 'kit', resend_broadcasts: 'resend', constantcontact: 'cc' };
  const kept = (id) => one('SELECT COUNT(*) AS n FROM newsletter_edition_pictures WHERE edition_id = ? AND kept = 1', id).n;

  section('another account');
  for (const [id, s] of Object.entries(SERVICE)) {
    clear();
    const m = mocks[id], key = m === 'mc' ? 'mailchimp' : m;
    const use = async (which) => {
      if (id === 'constantcontact') { mock.state.cc.signsIn = which === 'other' ? 'other' : 'first'; return finish(await signIn()); }
      return connect('admin', id, { api_key: (which === 'other' ? OTHER_KEYS : which === 'spare' ? SPARE_KEYS : KEYS)[key] });
    };
    await connect('admin', id, s.fields);
    if (id === 'constantcontact') await use('first');
    await choose('admin', '', id, s.audience, s.sender);
    check(`${id}: the account is noted`, target()?.account.startsWith(id === 'resend_broadcasts' ? 'key:' : 'id:') && target().again === 0 && !target().account.includes(s.fields.api_key ?? 'none'), JSON.stringify(target()));
    const e = await ready('editor', `Account ${id}`);
    await makeDraft('editor', e);
    check(`${id}: its draft is made`, record(e)?.state === 'made' && record(e).account === target().account, JSON.stringify(record(e)));
    if (id !== 'resend_broadcasts') {
      const same = await use('spare');
      check(`${id}: a new key or sign-in of the same account loses nothing`, same.status === 303 && !same.loc.includes('again') && target().again === 0 && record(e).state === 'made' && (await makeDraft('editor', e, { ask: 'draft-ask-update', action: 'draft-update' })).status === 303, say(same));
    }
    // An unrelated draft with the same number in the other account.
    const fresh = await ask('editor', e), before = confirmForm(await builder('editor', e, '?confirm=draft-update'), 'draft-update');
    const rid = record(e).remote_id;
    const foreign = JSON.parse(JSON.stringify(mock.state.drafts[m].get(rid)).replaceAll(`Account ${id} [${record(e).ref}]`, 'Somebody else’s spring appeal'));
    mock.state.other.drafts[m].set(rid, foreign);
    const theirs = JSON.stringify(foreign);
    // First: the other account's key goes in while the service can't be asked which one it is.
    if (id !== 'constantcontact' && id !== 'resend_broadcasts') {
      mock.fail({ service: m, match: id === 'mailchimp' ? /^GET \/$/ : /^GET \/account$/, status: 500 });
      const unsure = await use('other');
      check(`${id}: when it can’t be asked nothing is lost yet`, unsure.status === 303 && record(e).state === 'made' && target().again === 0, say(unsure));
    } else {
      const other = await use('other');
      check(`${id}: another account is said`, other.status === 303 && other.loc.includes('again') && target().again === 1 && record(e).state === 'left', say(other));
    }
    const w = writes();
    const late = await send('editor', e, before);
    check(`${id}: a page open since before can’t update the unrelated draft`, late.status === 409 && writes() === w && JSON.stringify(mock.state.other.drafts[m].get(rid)) === theirs, say(late));
    check(`${id}: the choice and the draft are then marked`, target().again === 1 && record(e).state === 'left', `${target().again} ${record(e).state}`);
    const late2 = await send('editor', e, fresh);
    check(`${id}: nor make one for the unrelated audience`, late2.status === 409 && writes() === w && mock.state.other.drafts[m].size === 1, say(late2));
    const page = await builder('editor', e, '?confirm=draft-update');
    check(`${id}: no Update is offered, the history line stays`, !page.includes('draft-ask-update') && !page.includes('id="nl-draft"') && !page.includes('value="draft-ask"') && /<strong>Draft created<\/strong> in/.test(page) && page.includes('can’t be updated from here') && page.includes('must be chosen again'));
    const list = await screen('admin');
    check(`${id}: the services screen asks to choose again`, list.includes('Choose again.') && !list.includes('<option value="" selected'));
    const pick = await screen('admin', `?for=default&service=${id}`);
    check(`${id}: and fills nothing in`, pick.includes('Unrelated') && !new RegExp(`<option value="${s.audience}"[^>]* selected`).test(pick));
    check(`${id}: audited without names`, audit('newsletter.choose_again').every((r) => /^\{"service":"\w+"\}$/.test(String(r.detail))) && audit('newsletter.choose_again').length > 0);
    const c2 = await choose('admin', '', id, s.audience, id === 'mailchimp' || id === 'resend_broadcasts' || id === 'kit' || id === 'constantcontact' ? s.sender : '3');
    const newOne = await makeDraft('editor', e);
    check(`${id}: after choosing again a new draft goes to the new account`, c2.status === 303 && newOne.status === 303 && mock.state.other.drafts[m].size === 2 && JSON.stringify(mock.state.other.drafts[m].get(rid)) === theirs, `${say(c2)} ${say(newOne)}`);
    // Disconnecting marks both, whatever is connected next.
    const off = await remove(id);
    check(`${id}: disconnecting closes them too`, off.status === 303 && target().again === 1 && record(e).state === 'left', `${say(off)} ${target().again} ${record(e).state}`);
  }
  await connect('admin', 'mailchimp', SERVICE.mailchimp.fields);
  await connect('admin', 'brevo', SERVICE.brevo.fields);
  await connect('admin', 'constantcontact', SERVICE.constantcontact.fields);
  mock.state.cc.signsIn = 'first';
  await finish(await signIn());
  const useMc = () => choose('admin', '', 'mailchimp', 'list-a', SERVICE.mailchimp.sender);
  const useCc = () => choose('admin', '', 'constantcontact', 'cc-list-1', 'office@example.invalid');

  section('names that changed');
  clear(); await useMc();
  const n1 = await ready('editor', 'Names');
  mock.state.mc.audiences[0].name = 'Somebody else';
  const renamed = await makeDraft('editor', n1);
  check('an audience with another name now is not used', renamed.status === 409 && renamed.text.includes('chooses the audience and sender again') && !writes() && target().again === 1 && !record(n1), say(renamed));
  mock.state.mc.audiences[0].name = 'Synthetic readers';
  await useMc();
  for (const a of mock.state.mc.audiences) a.campaign_defaults.from_name = 'Somebody Else';
  const from = await makeDraft('editor', n1);
  check('nor a sender', from.status === 409 && !writes(), say(from));
  for (const a of mock.state.mc.audiences) a.campaign_defaults.from_name = 'Synthetic News';
  await useMc();
  await makeDraft('editor', n1);
  const d1 = draftsOf('mailchimp')[0];
  d1.settings.title = 'Renamed by a person';
  const w1 = writes(), changedName = await makeDraft('editor', n1, { ask: 'draft-ask-update', action: 'draft-update' });
  check('a draft that no longer has our reference is not written over', changedName.status === 409 && writes() === w1 && record(n1).state === 'closed', say(changedName));

  section('updates that stop half way');
  clear(); await useMc();
  const h = await ready('editor', 'Half');
  await makeDraft('editor', h);
  await choose('admin', '', 'mailchimp', 'list-b', SERVICE.mailchimp.sender);
  mock.fail({ service: 'mc', match: /^PUT /, status: 400 });
  const no = await makeDraft('editor', h, { ask: 'draft-ask-update', action: 'draft-update' });
  check('a refused update changes nothing, the record included', no.status === 400 && no.text.includes('The draft was not changed') && record(h).state === 'made' && record(h).audience_name === 'Synthetic readers', `${say(no)} ${record(h).audience_name}`);
  mock.fail({ service: 'mc', match: /^GET \/campaigns\//, drop: true });
  const unread = await makeDraft('editor', h, { ask: 'draft-ask-update', action: 'draft-update' });
  check('nor one where the draft could not even be read', unread.text.includes('The draft was not changed') && record(h).state === 'made', say(unread));
  await post('editor', h, 'save', { subject: 'New made-up words' });
  mock.fail({ service: 'mc', match: /^PATCH /, status: 400 });
  const half = await makeDraft('editor', h, { ask: 'draft-ask-update', action: 'draft-update' });
  check('a half-done one says it is partly updated', half.status === 502 && half.text.includes('partly updated') && !half.text.includes('was not changed') && record(h).state === 'partial', say(half));
  check('and still names the audience the draft has', record(h).audience_name === 'Synthetic readers' && draftsOf('mailchimp')[0].recipients.list_id === 'list-a');
  const rest = await makeDraft('editor', h, { ask: 'draft-ask-update', action: 'draft-update' });
  check('pressing again finishes it', rest.status === 303 && record(h).state === 'made' && record(h).audience_name === 'Synthetic <b>friends</b>', say(rest));
  await useCc(); clear();
  const hc = await ready('editor', 'Half contact');
  await makeDraft('editor', hc);
  await post('editor', hc, 'save', { name: 'Half contact two' });
  mock.fail({ service: 'cc', match: /^PATCH /, status: 400 });
  const halfCc = await makeDraft('editor', hc, { ask: 'draft-ask-update', action: 'draft-update' });
  check('Constant Contact: partly updated is said too', halfCc.status === 502 && halfCc.text.includes('partly updated') && record(hc).state === 'partial', say(halfCc));
  const lookAt = 'Check that the unsubscribe link shows before you send';
  await makeDraft('editor', hc, { ask: 'draft-ask-update', action: 'draft-update' });
  check('Constant Contact: the question and the result both say to check the unsubscribe link', (await builder('editor', hc, '?confirm=draft')).split(lookAt).length === 3 && (await builder('editor', hc)).includes(lookAt));
  const bigData = { v: 1, next: 41, blocks: [], settings: {} };
  const small = JSON.parse(one('SELECT data FROM newsletter_editions WHERE id = ?', hc).data);
  bigData.settings = small.settings;
  for (let i = 1; i <= 40; i++) bigData.blocks.push({ id: i, type: 'text', text: 'Made-up words. '.repeat(265) });
  const large = await ready('editor', 'Large');
  run('UPDATE newsletter_editions SET data = ? WHERE id = ?', JSON.stringify(bigData), large);
  check('Constant Contact: a large edition is warned about before', /KB\. Constant Contact may not take one this large/.test(await builder('editor', large, '?confirm=draft')), formsOf(await builder('editor', large, '?confirm=draft')).find((f) => f.includes('id="nl-draft"')));
  await useMc();
  check('other services do not say it', !formsOf(await builder('editor', hc, '?confirm=draft')).find((f) => f.includes('id="nl-draft"')).includes(lookAt));

  section('what was confirmed');
  clear();
  const c1 = await ready('editor', 'Confirmed');
  const yes = await ask('editor', c1);
  await choose('admin', '', 'mailchimp', 'list-b', SERVICE.mailchimp.sender);
  const other = await send('editor', c1, yes);
  check('a choice changed since the question is not used', other.status === 409 && other.text.includes('was changed since you were asked') && !writes() && !record(c1), say(other));
  const again = await ask('editor', c1);
  const v = target().version;
  run("UPDATE newsletter_targets SET audience_id = 'list-a', audience_name = 'Synthetic readers' WHERE group_key = ''");
  check('nor another one with the same version number', target().version === v && (await send('editor', c1, again)).status === 409 && !writes());
  const none = await ask('editor', c1); none.delete('choice');
  check('nor an answer that does not say what was confirmed', (await send('editor', c1, none)).status === 409 && !writes());
  const own = await create('editor', 'Group choice', 'north');
  await post('editor', own, 'add-story:synthetic-one', { subject: 'North words' });
  run("DELETE FROM newsletter_targets WHERE group_key = 'north'");
  const byDefault = await ask('editor', own);
  await choose('admin', 'north', 'brevo', '7', '3');
  check('nor the group’s own, chosen after the default was confirmed', (await send('editor', own, byDefault)).status === 409 && !writes() && !record(own));

  section('what changes while the service is asked');
  const DOMAINS = /^GET \/verified-domains$/;
  const during = async (name, who, change, back) => {
    clear(); await useMc();
    const id = await ready(who, name);
    const form = await ask(who, id);
    const out = await meanwhile('mc', DOMAINS, () => send(who, id, form), () => change(id));
    check(`${name}: nothing is made`, [403, 404, 409].includes(out.status) && !writes() && !record(id), say(out));
    await back?.();
  };
  await during('the choice changes', 'editor', () => run("UPDATE newsletter_targets SET audience_id = 'list-b', audience_name = 'x', version = version + 1 WHERE group_key = ''"));
  await during('the edition is saved again', 'editor', (id) => run('UPDATE newsletter_editions SET version = version + 1 WHERE id = ?', id));
  await during('the person loses the right', 'editor', () => run("UPDATE users SET role_id = 'maker', role_stamp = COALESCE(role_stamp, 0) + 1 WHERE id = ?", PEOPLE.editor.id), () => run('UPDATE users SET role_id = NULL, role_stamp = COALESCE(role_stamp, 0) + 1 WHERE id = ?', PEOPLE.editor.id));
  await during('the account is disabled', 'editor', () => run("UPDATE users SET status = 'disabled' WHERE id = ?", PEOPLE.editor.id), () => run("UPDATE users SET status = 'active' WHERE id = ?", PEOPLE.editor.id));
  await during('newsletters are turned off', 'editor', async () => { feature('groups'); await sleep(1100); }, async () => { feature('newsletters', 'groups'); await sleep(1100); });
  await during('the key is replaced', 'editor', () => connect('admin', 'mailchimp', { api_key: SPARE_KEYS.mailchimp }), () => connect('admin', 'mailchimp', SERVICE.mailchimp.fields));
  {
    clear(); await choose('admin', 'north', 'mailchimp', 'list-a', SERVICE.mailchimp.sender);
    const id = await create('north', 'Moved away', 'north');
    await post('north', id, 'add-story:synthetic-one', { subject: 'North news' });
    const form = await ask('north', id);
    const out = await meanwhile('mc', DOMAINS, () => send('north', id, form), () => run("UPDATE newsletter_editions SET group_key = 'south' WHERE id = ?", id));
    check('the edition moves to another group: nothing is made', [403, 404].includes(out.status) && !writes() && !record(id), say(out));
  }
  {
    clear(); await useMc();
    const id = await ready('editor', 'Disconnected meanwhile');
    const form = await ask('editor', id);
    const out = await meanwhile('mc', /^POST \/campaigns$/, () => send('editor', id, form), () => remove('mailchimp'));
    check('disconnected while the draft is made: said, and never offered for an update', out.status === 409 && record(id).state === 'left' && !(await builder('editor', id)).includes('draft-ask-update'), `${say(out)} ${record(id)?.state}`);
    await connect('admin', 'mailchimp', SERVICE.mailchimp.fields);
  }
  {
    clear(); await useMc();
    const id = await ready('editor', 'Slow look');
    mock.fail({ service: 'mc', match: /^POST \/campaigns$/, drop: true });
    await makeDraft('editor', id);
    const old = record(id);
    check('an unclear draft', old.state === 'unknown');
    const look = fieldsOf(formsOf(await builder('editor', id)).find((f) => f.includes('id="nl-look"')));
    look.set('do', 'draft-look');
    const sure = await ask('editor', id); sure.set('sure', 'yes');
    mock.state.drafts.mc.set('late', { id: 'late', web_id: 5, status: 'save', settings: { title: `Slow look [${old.ref}]` }, recipients: {} });
    let made;
    const out = await meanwhile('mc', /^GET \/campaigns$/, () => send('editor', id, look), async () => { made = await send('editor', id, sure); });
    check('a slow look never puts an old draft on a newer record', made.status === 303 && record(id).ref !== old.ref && record(id).state === 'made' && record(id).remote_id !== 'late' && !out.loc.includes('found'), `${say(made)} ${say(out)} ${JSON.stringify(record(id))}`);
    const n = mock.state.requests.length;
    check('and looking is only for a draft that may exist', (await send('editor', id, look)).status === 409 && mock.state.requests.length === n && record(id).state === 'made');
  }

  section('pictures and words after a refusal');
  clear(); await useMc();
  const p = await ready('editor', 'Refused');
  mock.fail({ service: 'mc', match: /^POST \/campaigns$/, status: 400 });
  const refusedMake = await makeDraft('editor', p);
  const after = await builder('editor', p);
  check('a refused draft keeps no pictures and is not called made', refusedMake.status === 400 && kept(p) === 0 && !after.includes('made into a draft') && !record(p), `${say(refusedMake)} ${kept(p)}`);
  mock.fail({ service: 'mc', match: /^POST \/campaigns$/, drop: true });
  await makeDraft('editor', p);
  check('an unclear one keeps them and says it may have been', kept(p) > 0 && (await builder('editor', p)).includes('or may have been made into a draft'));
  const emoji = await ready('editor', 'a'.repeat(59) + '😀 b');
  await makeDraft('editor', emoji);
  check('a long name is cut between characters', [...mock.state.drafts.mc.values()].some((d) => d.settings.title.startsWith('a'.repeat(59) + ' [IMC-') && d.settings.title.isWellFormed()), [...mock.state.drafts.mc.values()].map((d) => d.settings.title).join());

  section('Constant Contact’s sign-in');
  clear();
  const row = () => one("SELECT * FROM service_secrets WHERE service = 'constantcontact'");
  const tokens = () => Object.keys(JSON.parse(row()?.secrets ?? '{}')).filter((k) => k.includes('token'));
  mock.state.cc.tokenDelay = 1500;
  let b = await signIn(), calls = mock.state.cc.tokenCalls.length;
  const trading = async () => { for (let i = 0; i < 100 && mock.state.cc.tokenCalls.length === calls; i++) await sleep(20); };
  let going = finish(b); await trading();
  await remove('constantcontact');
  let r = await going;
  check('disconnected while signing in: no token is kept', r.status === 400 && r.text.includes('changed or removed while you were signing in') && tokens().length === 0, `${say(r)} ${tokens()}`);
  await connect('admin', 'constantcontact', SERVICE.constantcontact.fields);
  b = await signIn(); calls = mock.state.cc.tokenCalls.length;
  going = finish(b); await trading();
  await connect('admin', 'constantcontact', { client_id: 'synthetic-cc-client-two', client_secret: KEYS.ccSecret });
  r = await going;
  check('the client id changed while signing in: no token is kept', r.status === 400 && tokens().length === 0, `${say(r)} ${tokens()}`);
  mock.state.cc.tokenDelay = 0;
  await connect('admin', 'constantcontact', SERVICE.constantcontact.fields);
  check('signing in works again', (await finish(await signIn())).loc.includes('n=cc') && tokens().length === 2);
  mock.state.cc.access.clear();
  mock.fail({ service: 'ccauth', match: /^POST \/token$/, status: 401, body: { error: 'invalid_client' } });
  const unsure = await req('admin', 'POST', '/admin/newsletter-services', await checkForm('constantcontact'));
  check('a refusal that is not about the sign-in keeps it', unsure.status === 502 && tokens().length === 2, `${say(unsure)} ${tokens()}`);
  check('and it works when that has passed', (await req('admin', 'POST', '/admin/newsletter-services', await checkForm('constantcontact'))).text.includes('The connection works'));
  // Two servers on one database renew at the same moment.
  await start(ROOT, {}, PORT + 5);
  mock.state.cc.access.clear();
  mock.state.cc.tokenDelay = 900;
  calls = mock.state.cc.tokenCalls.length;
  const form = new URLSearchParams([...(await checkForm('constantcontact')).entries()]);
  const at = (port) => fetch(`http://localhost:${port}/admin/newsletter-services`, { method: 'POST', body: form, headers: { Cookie: PEOPLE.admin.cookie, Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' } }).then((x) => x.text());
  const both = await Promise.all([at(PORT), at(PORT + 5)]);
  check('two servers renewing at once use the refresh token once and both go on', both.every((t) => t.includes('The connection works')) && mock.state.cc.tokenCalls.length === calls + 1 && tokens().length === 2, `${both.map((t) => t.match(/role="(alert|status)"[^>]*>[^<]*/)?.[0])} ${mock.state.cc.tokenCalls.length - calls} ${tokens()}`);
  mock.state.cc.tokenDelay = 0;
  check('nothing is left claimed', !one("SELECT 1 FROM app_state WHERE key = 'newsletter_cc_renewing'"));
  run("INSERT INTO app_state (key, value, updated_at) VALUES ('newsletter_cc_renewing', 'stopped', ?)", Date.now() - 60_000);
  mock.state.cc.access.clear();
  check('a claim left by a server that stopped does not block', (await at(PORT)).includes('The connection works'));
  second.kill();
  // Everything typed comes from the server's environment.
  await remove('constantcontact');
  run("DELETE FROM service_secrets WHERE service = 'constantcontact'");
  await stop();
  await start(ROOT, { CONSTANTCONTACT_CLIENT_ID: KEYS.ccId, CONSTANTCONTACT_CLIENT_SECRET: KEYS.ccSecret });
  r = await finish(await signIn());
  check('with its details set by the server it can be connected', r.status === 303 && tokens().length === 2, say(r));
  check('and used', (await req('admin', 'POST', '/admin/newsletter-services', await checkForm('constantcontact'))).text.includes('The connection works'));
  r = await remove('constantcontact');
  check('and disconnected on the screen', r.status === 303 && tokens().length === 0 && (await screen('admin')).includes('Connect to Constant Contact'), say(r));
  await stop();
  await start();
  await connect('admin', 'constantcontact', SERVICE.constantcontact.fields);

  section('choosing from lists that changed');
  clear();
  const open1 = async (service) => fieldsOf(formsOf(await screen('admin', `?for=default&service=${service}`)).find((f) => f.includes('value="choose"')));
  const save = (form, audience, sender) => { form.set('audience', audience); form.set('sender', sender); return req('admin', 'POST', '/admin/newsletter-services', form); };
  run("DELETE FROM newsletter_targets");
  await connect('admin', 'brevo', SERVICE.brevo.fields);
  const opened = await open1('brevo');
  await connect('admin', 'brevo', { api_key: OTHER_KEYS.brevo });
  r = await save(opened, '7', '3');
  check('a list picked in one account is not saved for another', r.status === 409 && !target() && r.text.includes('Choose from the lists as they are now'), `${say(r)} ${JSON.stringify(target())}`);
  check('and nothing is filled in then', !/<option value="[^"]+"[^>]* selected[^>]*>[^<]*(Unrelated|Synthetic list)/.test(r.text) && r.text.includes('Unrelated'));
  await connect('admin', 'brevo', { api_key: KEYS.brevo });
  const older = await open1('mailchimp');
  mock.state.mc.audiences[0].name = 'Renamed readers';
  r = await save(older, 'list-a', SERVICE.mailchimp.sender);
  check('nor a list renamed since', r.status === 409 && !target(), say(r));
  mock.state.mc.audiences[0].name = 'Synthetic readers';
  const bare = await open1('mailchimp'); bare.delete('offer');
  check('nor one without what was shown', (await save(bare, 'list-a', SERVICE.mailchimp.sender)).status === 409 && !target());

  section('an answer without an account');
  for (const [id, m, match] of [['brevo', 'brevo', /^GET \/account$/], ['mailchimp', 'mc', /^GET \/$/], ['kit', 'kit', /^GET \/account$/]]) {
    await connect('admin', id, SERVICE[id].fields);
    await choose('admin', '', id, SERVICE[id].audience, SERVICE[id].sender);
    const odd = await ready('editor', `Odd ${id}`);
    await makeDraft('editor', odd);
    mock.fail({ service: m, match, status: 200, body: {} });
    const c1 = await req('admin', 'POST', '/admin/newsletter-services', await checkForm(id));
    check(`${id}: one odd answer loses nothing`, !c1.text.includes('The connection works') && target().again === 0 && record(odd).state === 'made', `${say(c1)} ${target().again} ${record(odd)?.state}`);
  }

  section('a renamed organization');
  if (tokens().length === 0) await finish(await signIn());
  await useCc();
  const named = await ready('editor', 'Own name');
  const org = one('SELECT * FROM organization_settings WHERE id = 1');
  const askedAs = await ask('editor', named);
  const config = JSON.stringify({ ...(org ? JSON.parse(org.config) : {}), name: 'Synthetic Fellowship' });
  run('INSERT INTO organization_settings (id, config, version, updated_at) VALUES (1, ?, 1, 1) ON CONFLICT (id) DO UPDATE SET config = excluded.config, version = version + 1', config);
  await sleep(1500);
  const oldName = await send('editor', named, askedAs);
  check('the new name is shown before it is used', oldName.status === 409 && !record(named), say(oldName));
  const newName = await makeDraft('editor', named);
  check('and nobody has to choose again', newName.status === 303 && draftsOf('constantcontact').at(-1).activity.from_name === 'Synthetic Fellowship' && target().again === 0, say(newName));
  if (org) run('UPDATE organization_settings SET config = ?, version = version + 1 WHERE id = 1', org.config); else run('DELETE FROM organization_settings');
  await sleep(1500);

  section('an unclear draft and a new key');
  clear();
  await connect('admin', 'resend_broadcasts', SERVICE.resend_broadcasts.fields);
  await choose('admin', '', 'resend_broadcasts', 'seg-1', SERVICE.resend_broadcasts.sender);
  const hazy = await ready('editor', 'Hazy');
  mock.fail({ service: 'resend', match: /^POST \/broadcasts$/, status: 502 });
  await makeDraft('editor', hazy);
  const wasUnknown = record(hazy)?.state;
  await connect('admin', 'resend_broadcasts', { api_key: OTHER_KEYS.resend });
  await choose('admin', '', 'resend_broadcasts', 'seg-1', SERVICE.resend_broadcasts.sender);
  const unticked = await makeDraft('editor', hazy);
  check('the tick is still asked for', wasUnknown === 'unknown' && record(hazy).state === 'left' && unticked.status === 400 && (await builder('editor', hazy, '?confirm=draft')).includes('name="sure"'), `${wasUnknown} ${record(hazy).state} ${say(unticked)}`);
  check('and with it a new one is made', (await makeDraft('editor', hazy, { extra: { sure: 'yes' } })).status === 303 && record(hazy).state === 'made');
  const was = record(hazy);
  mock.fail({ service: 'resend', match: /^POST \/broadcasts$/, status: 422 });
  await makeDraft('editor', hazy);
  check('a refused new one leaves the last draft’s person and time', record(hazy).ref === was.ref && record(hazy).made_at === was.made_at && record(hazy).made_by === was.made_by && record(hazy).state === 'made');
  // A second attempt cut off, with a finished draft before it, and then another account.
  mock.fail({ service: 'resend', match: /^POST \/broadcasts$/, status: 502 });
  await makeDraft('editor', hazy);
  check('an unclear second one does not carry the first one’s time', record(hazy).state === 'unknown' && record(hazy).made_at === null);
  mock.slow({ service: 'resend', match: /^POST \/broadcasts$/, ms: 1500 });
  const third = makeDraft('editor', hazy, { extra: { sure: 'yes' } });
  let midway;
  for (let i = 0; i < 100 && midway?.state !== 'sending'; i++) { await sleep(20); midway = record(hazy); }
  check('nor one that is cut off', midway.state === 'sending' && midway.made_at === null, JSON.stringify(midway));
  await third;
  // The same lists in another order are the same lists.
  const listed = await open1('mailchimp');
  mock.state.mc.audiences.reverse();
  check('the order of the lists does not matter', mock.state.mc.audiences.length > 1 && (await save(listed, 'list-a', SERVICE.mailchimp.sender)).status === 303);
  mock.state.mc.audiences.reverse();

  section('test addresses in production');
  const warned = async (env) => {
    const from = logs.length;
    await start(ROOT, { NODE_ENV: 'production', ...env }, PORT + 5);
    second.kill();
    await new Promise((done) => second.once('exit', done));
    return logs.slice(from).join('');
  };
  check('used ones are warned about at start', /\[newsletter\] WARNING: .*NEWSLETTER_BREVO_API_URL.*test address/.test(await warned({ NEWSLETTER_TEST_ENDPOINTS: '1' })));
  check('ignored ones too', /\[newsletter\] WARNING: .*ignored/.test(await warned({ NEWSLETTER_TEST_ENDPOINTS: '' })));
  check('without any there is no warning', !(await warned(Object.fromEntries(Object.keys(mock.env(1)).map((k) => [k, ''])))).includes('[newsletter]'));

  const lines = mock.state.requests.filter((x) => x.service !== 'ccauth');
  check('still nothing but the documented shapes, and no send or schedule', mock.state.problems.length === 0 && !lines.some((x) => /send(?!ers|ing)|schedule|actions|members|subscribers/i.test(x.path)), mock.state.problems.join(' | ').slice(0, 500));
  clear();
}

// ================= 5. the browser =================
async function browserChecks() {
  section('the browser');
  if (!process.env.PLAYWRIGHT_ROOT) { console.log('SKIP  browser checks (set PLAYWRIGHT_ROOT)'); return; }
  if (!findPlaywright()) return;
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'node_modules', 'x.js'));
  const { chromium } = await import(pathToFileURL(require.resolve('playwright')).href).then((m) => m.default ?? m);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  const axe = process.env.AXE_JS ? fs.readFileSync(process.env.AXE_JS, 'utf8') : '';
  if (!axe) console.log('SKIP  axe (set AXE_JS)');
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  if (!server || server.exitCode !== null || server.signalCode !== null) await start();
  if (!PEOPLE.admin) { people(); feature('newsletters', 'groups'); await sleep(1200); }
  run('DELETE FROM newsletter_targets');
  await connect('admin', 'mailchimp', SERVICE.mailchimp.fields);
  await connect('admin', 'brevo', SERVICE.brevo.fields);
  await choose('admin', '', 'mailchimp', 'list-a', SERVICE.mailchimp.sender);
  await choose('admin', 'north', 'brevo', '7', '3');
  for (const m of Object.values(mock.state.drafts)) m.clear();
  const errors = [];
  const open = async (who, { width = 1280, height = 900, dark = false, ...options } = {}) => {
    run('UPDATE users SET new_dashboard = ?, color_scheme = ? WHERE id = ?', dark ? 1 : 0, dark ? 'dark' : 'device', PEOPLE[who].id);
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce', ...(dark ? { colorScheme: 'dark' } : {}), ...options });
    const [name, value] = PEOPLE[who].cookie.split('=');
    await context.addCookies([{ name, value, domain: 'localhost', path: '/', secure: true }]);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/status of (400|403|404|409|502)|Blocked script execution|net::ERR_FAILED/.test(m.text())) errors.push(m.text()); });
    return { context, page };
  };
  const shot = async (page, name, opts = { fullPage: true }) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), ...opts }); };
  const look = async (page, name) => {
    check(`${name}: no sideways scroll`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(await page.evaluate(() => document.documentElement.scrollWidth)));
    const small = await page.$$eval('main :is(button, select, summary, input:not([type=hidden]):not([type=checkbox]), a.nls-link, a.nl-link)', (els) => els.filter((el) => { const b = el.getBoundingClientRect(); return b.width > 2 && b.height > 2 && b.height < 43.5 && !el.classList.contains('nl-sr') && !el.closest('.nl-hint, .admin-note'); }).map((el) => `${el.tagName} ${el.textContent.trim().slice(0, 30)} ${Math.round(el.getBoundingClientRect().height)}`));
    check(`${name}: targets are 44px`, small.length === 0, small.slice(0, 5).join('; '));
    if (!axe) return;
    await page.addScriptTag({ content: axe });
    const found = await page.evaluate(async () => (await window.axe.run({ exclude: [['#nl-frame'], ['.nl-look']] }, { resultTypes: ['violations'] })).violations.map((v) => ({ id: v.id, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) })));
    check(`axe: ${name}`, found.length === 0, JSON.stringify(found).slice(0, 600));
  };
  const e = await ready('editor', 'Browser edition', 'A made-up October');
  const sendTab = async (p) => { await p.waitForSelector('[role=tab][data-tab=Send]'); await p.click('[role=tab][data-tab=Send]'); };
  for (const [width, dark] of [[1280, false], [1280, true], [390, false], [360, false]]) {
    const tag = `${width}${dark ? '-dark' : ''}`;
    {
      const { context, page } = await open('admin', { width, dark });
      await page.goto(`${BASE}/admin/newsletter-services`);
      await page.click('#nls-mailchimp summary');
      await look(page, `the services screen at ${tag}`);
      await shot(page, `connect-${tag}`);
      await page.goto(`${BASE}/admin/newsletter-services?for=default#nls-pick`);
      await look(page, `choosing at ${tag}`);
      await shot(page, `choose-${tag}`, { fullPage: false });
      await context.close();
    }
    {
      const { context, page } = await open('editor', { width, dark });
      await page.goto(`${BASE}/admin/newsletters/${e}`);
      await sendTab(page);
      await look(page, `the Send tab before at ${tag}`);
      await page.locator('#nl-service').scrollIntoViewIfNeeded();
      await shot(page, `send-before-${tag}`, { fullPage: false });
      await context.close();
    }
  }
  {
    const { context, page } = await open('editor');
    await page.goto(`${BASE}/admin/newsletters/${e}`);
    await sendTab(page);
    await page.fill('#nl-subject', 'A made-up November');
    // By keyboard, with a change not yet saved.
    await page.focus('button[value="draft-ask"]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#nl-draft');
    check('asking with JavaScript saves first', one('SELECT subject FROM newsletter_editions WHERE id = ?', e).subject === 'A made-up November' && draftsOf('mailchimp').length === 0);
    check('the question has the focus', await page.evaluate(() => document.activeElement?.closest('#nl-draft') !== null));
    await look(page, 'the question');
    await shot(page, 'ask-1280', { fullPage: false });
    await page.click('#nl-draft button[value="draft"]');
    await page.waitForSelector('text=Draft created. Nothing has been sent.');
    check('the draft is made in the browser', draftsOf('mailchimp').length === 1);
    await sendTab(page);
    await look(page, 'the Send tab after');
    await page.locator('#nl-service').scrollIntoViewIfNeeded();
    await shot(page, 'send-after-1280', { fullPage: false });
    await context.close();
  }
  for (const [width, dark] of [[1280, true], [390, false]]) {
    const { context, page } = await open('editor', { width, dark });
    await page.goto(`${BASE}/admin/newsletters/${e}?n=drafted`);
    await sendTab(page);
    await page.locator('#nl-service').scrollIntoViewIfNeeded();
    await look(page, `after at ${width}${dark ? '-dark' : ''}`);
    await shot(page, `send-after-${width}${dark ? '-dark' : ''}`, { fullPage: false });
    await context.close();
  }
  for (const [width, dark] of [[1280, false], [390, true]]) {
    const u = await ready('editor', `Error ${width}`);
    mock.fail({ service: 'mc', match: /^POST \/campaigns$/, drop: true });
    const { context, page } = await open('editor', { width, dark });
    await page.goto(`${BASE}/admin/newsletters/${u}`);
    await sendTab(page);
    await page.click('button[value="draft-ask"]');
    await page.waitForSelector('#nl-draft');
    await page.click('#nl-draft button[value="draft"]');
    await page.waitForSelector('#nl-look');
    await look(page, `an unclear answer at ${width}`);
    await shot(page, `error-${width}${dark ? '-dark' : ''}`, { fullPage: false });
    await context.close();
  }
  {
    const n = await ready('editor', 'No script');
    const { context, page } = await open('editor', { width: 390, javaScriptEnabled: false });
    await page.goto(`${BASE}/admin/newsletters/${n}`);
    await page.click('button[value="draft-ask"]');
    await page.click('#nl-draft button[value="draft"]');
    check('a draft can be made without JavaScript', await page.isVisible('text=Draft created. Nothing has been sent.') && record(n)?.state === 'made');
    await context.close();
  }
  // What an administrator and an editor see once another account is connected, and what Constant Contact's question adds.
  await connect('admin', 'constantcontact', SERVICE.constantcontact.fields);
  mock.state.cc.signsIn = 'first';
  await finish(await signIn());
  await choose('admin', '', 'constantcontact', 'cc-list-1', 'office@example.invalid');
  const cc = await ready('editor', 'October edition', 'A made-up October');
  await makeDraft('editor', cc);
  const part = async (page, selector, name) => { if (SHOTS) await page.locator(selector).screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
  const sizes = [[1280, false], [1280, true], [390, false], [360, true]];
  for (const [width, dark] of sizes) {
    const tag = `${width}${dark ? '-dark' : ''}`;
    const { context, page } = await open('editor', { width, dark });
    await page.goto(`${BASE}/admin/newsletters/${cc}?confirm=draft`);
    await look(page, `Constant Contact’s question at ${tag}`);
    await part(page, '#nl-draft', `confirm-${tag}`);
    await page.goto(`${BASE}/admin/newsletters/${cc}`);
    await sendTab(page);
    await look(page, `Constant Contact’s draft at ${tag}`);
    await part(page, '#nl-service', `made-${tag}`);
    await context.close();
  }
  mock.state.cc.signsIn = 'other';
  await finish(await signIn());
  mock.state.cc.signsIn = 'first';
  for (const [width, dark] of sizes) {
    const tag = `${width}${dark ? '-dark' : ''}`;
    {
      const { context, page } = await open('admin', { width, dark });
      await page.goto(`${BASE}/admin/newsletter-services?n=ccagain`);
      await look(page, `choose again at ${tag}`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `again-screen-${tag}.png`) });
      await context.close();
    }
    const { context, page } = await open('editor', { width, dark });
    await page.goto(`${BASE}/admin/newsletters/${cc}`);
    await sendTab(page);
    await look(page, `the Send tab, to choose again, at ${tag}`);
    await part(page, '#nl-service', `again-send-${tag}`);
    await context.close();
  }
  check('no errors in the browser', errors.length === 0, errors.join(' | ').slice(0, 600));
}

try {
  await mock.listen(MOCK_PORT);
  if (ONLY.includes('adapters')) await adapterChecks();
  if (ONLY.includes('old')) await oldRelease();
  if (ONLY.includes('server')) await serverChecks();
  if (ONLY.includes('safety')) await safetyChecks();
  if (ONLY.includes('browser')) await browserChecks();
} finally {
  await browser?.close();
  second?.kill();
  await stop();
  await mock.close();
  if (fails && process.env.VERBOSE) console.log(logs.join('').slice(-3000));
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
