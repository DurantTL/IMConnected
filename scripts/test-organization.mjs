#!/usr/bin/env node
// Organization details (issues #255, #301), against the BUILT server: (1) with nothing saved every page, feed and email is what
// the release before sends, byte for byte, (2) who may change them, refused values and conflicts, (3) every place follows
// a changed value, hostile text included, (4) prerendered pages, (5) time zones either side of midnight and across
// daylight saving, (6) a damaged row, (7) the release before on the newer database, (8) only known files read the
// built-in values, (9) the area served and the organization's word, with no fixed "Iowa", "Missouri" or "conference" left. Throwaway DATA_DIR, synthetic data only, a local mock of the email service, no network.
//   npm run build
//   node scripts/test-organization.mjs        # from the repo root; PORT (default 18255, also PORT+1 and PORT+2)
// BASE_REF (default origin/main) is the release compared with; BASE_ROOT uses an already built checkout.
// SHOTS=<folder> saves screenshots (PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1).
import { withoutSearchDetails } from './without-search-details.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer } from 'vite';
import { TOTP, Secret } from 'otpauth';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { withoutEntranceScript } from './without-entrance-script.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 18255), OLD_PORT = PORT + 1, MAIL_PORT = PORT + 2;
const BASE = `http://localhost:${PORT}`, OLD = `http://localhost:${OLD_PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-org-'));
const dataDir = path.join(scratch, 'data'), oldDir = path.join(scratch, 'data-old');
const AUTH_SECRET = 'synthetic-organization-' + 's'.repeat(40);
const SHOTS = process.env.SHOTS || '';
let passes = 0, fails = 0, db;
const logs = [], mails = [], servers = new Map();
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const diff = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return `${JSON.stringify(a.slice(Math.max(0, i - 100), i + 100))} | ${JSON.stringify(b.slice(Math.max(0, i - 100), i + 100))}`; };

const mailServer = http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c;
  try { const m = JSON.parse(raw); for (const x of Array.isArray(m) ? m : [m]) mails.push({ ...x, port: req.headers['x-test'] }); } catch { /* not ours */ }
  res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"id":"mock"}');
});

async function start(root, port, dir, extra = {}) {
  await stop(port);
  const s = spawn(process.execPath, [...(extra.TEST_NOW ? ['--require', path.join(ROOT, 'scripts/test-clock-preload.cjs')] : []), 'dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir, SITE_URL: BASE, AUTH_SECRET, RESEND_API_KEY: 'mock-resend-key', EMAIL_FROM: 'Synthetic <noreply@example.test>', EMAIL_REPLY_TO: '', EMAIL_CONFIRM_SECRET: 'synthetic-confirm-' + 'c'.repeat(40), EMAIL_API_URL: `http://localhost:${MAIL_PORT}/emails`, PUBLISH_TOKEN: 'synthetic-publish-' + 'p'.repeat(32), TURNSTILE_SECRET_KEY: '', DISCORD_WEBHOOK_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', SUBMIT_RATE_LIMIT: '100', NODE_OPTIONS: '--require ' + path.join(ROOT, 'scripts/test-dns-preload.cjs'), NO_PROXY: 'localhost,127.0.0.1', ...extra },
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

// ---------- the release before ----------
function release(ref) {
  if (process.env.BASE_ROOT) return process.env.BASE_ROOT;
  const dir = path.join(scratch, 'release'); fs.mkdirSync(dir);
  try { execFileSync('sh', ['-c', 'git archive "$1" -o "$2/r.tar" && tar -x -f "$2/r.tar" -C "$2"', 'sh', ref, dir], { cwd: ROOT, stdio: 'ignore' }); } catch { return null; }
  let m = ROOT; while (!fs.existsSync(path.join(m, 'node_modules/astro')) && path.dirname(m) !== m) m = path.dirname(m);
  fs.symlinkSync(path.join(m, 'node_modules'), path.join(dir, 'node_modules'));
  execFileSync(process.execPath, [path.join(m, 'node_modules/astro/bin/astro.mjs'), 'build'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

// ---------- synthetic data ----------
const P = {};
function person(key, role = 'editor', roleId = null) {
  const now = Date.now(), token = randomBytes(32).toString('base64url');
  const id = Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, 'full', 'active', ?, ?, ?)", `${key}@e2e-mail.com`, `Synthetic ${key}`, role, now, now, now).lastInsertRowid);
  if (roleId) run('UPDATE users SET role_id = ? WHERE id = ?', roleId, id);
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', createHash('sha256').update(token).digest('hex'), id, now, now, now + 10 * 86_400_000, now);
  P[key] = { id, token };
}
async function req(who, method, url, fields, { base = BASE, origin } = {}) {
  const h = who ? { Cookie: `__Host-imc_session=${P[who].token}` } : {};
  if (method !== 'GET') h.Origin = origin ?? BASE;
  let body;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(base + url, { method, headers: h, body, redirect: 'manual' });
  return { status: res.status, text: await res.text(), loc: res.headers.get('location') ?? '', headers: res.headers };
}
const get = (url, who, o) => req(who, 'GET', url, undefined, o);
const post = (url, fields, who = 'admin', o) => req(who, 'POST', url, fields, o);

const DEFAULTS = { name: 'IMConnected', tagline: 'Stories of faith in action across Iowa and Missouri', description: 'News, features and stories from the churches, schools and ministries of the Iowa-Missouri Conference of Seventh-day Adventists.', publisher: 'Iowa-Missouri Conference of Seventh-day Adventists', publisherUrl: 'https://imsda.org', contactEmail: 'communication@imsda.org', timeZone: 'America/Chicago', placeOne: 'Church', placeMany: 'Churches', areaServed: 'Iowa and Missouri', orgWord: 'conference' };
const MADE_UP = { name: 'Lantern Weekly', tagline: 'Notes from the Northern Harbor District', description: 'Synthetic news from a made-up district of learning centers.', publisher: 'Northern Harbor District', publisherUrl: 'https://harbor.example.org', contactEmail: 'desk@harbor.example.org', timeZone: 'Pacific/Auckland', placeOne: 'Campus', placeMany: 'Campuses', areaServed: 'Sample Coast and Isles', orgWord: 'union' };
const version = () => one('SELECT version FROM organization_settings WHERE id = 1')?.version ?? 0;
/** Save through the screen; `over` changes fields from what is saved now. */
async function save(over, { who = 'admin', ver = version(), pageUser, was = true, origin } = {}) {
  const row = one('SELECT config FROM organization_settings WHERE id = 1');
  const now = { ...DEFAULTS, ...(row ? JSON.parse(row.config) : {}) };
  const fields = { ...now, ...over, version: String(ver), page_user: String(pageUser ?? P[who].id) };
  if (was) for (const [k, v] of Object.entries(was === true ? now : was)) fields[`was_${k}`] = v;
  return post('/admin/organization', fields, who, { origin });
}
const escape = (v) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const titleOf = (html) => /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '';
const metaOf = (html, name) => new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`).exec(html)?.[1] ?? '';
/** The markup without attribute values (quoted text there is inert) or structured data (parsed on its own below). */
const bare = (html) => html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, '').replace(/="[^"]*"/g, '=""');
/**
 * What is left of "Iowa", "Missouri" or "conference" once addresses, class names, keys and the organization's own section
 * settings (the News category "Conference", edited at /admin/sections) are set aside.
 */
function leftover(html) {
  let t = html.replace(/<style\b[\s\S]*?<\/style>/g, '').replace(/<script\b(?![^>]*ld\+json)[\s\S]*?<\/script>/g, '')
    .replace(/conference-strip|\/news\/conference\/|value="conference"|data-[a-z-]+="conference"|>\s*Conference\s*</g, '');
  const found = /Iowa|Missouri|Des Moines|\bconference\b/i.exec(t);
  return found ? t.slice(Math.max(0, found.index - 120), found.index + 60) : '';
}
const textOf = (html) => html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

// ---------- the pages, feeds and emails compared and followed ----------
const PUBLIC = ['/', '/news/', '/news/churches/', '/features/', '/stories/synthetic-story/', '/stories/synthetic-event/', '/announcements/', '/issues/', '/issues/1/', '/churches/', '/churches/synthetic-hill/', '/stories.json', '/rss.xml', '/api/navigation', '/api/churches', '/submit/', '/submit/thanks/', '/search/', '/confirm/', '/no-such-page/'];
const PRERENDERED = ['/submit/', '/submit/thanks/', '/search/', '/confirm/', '/no-such-page/'];
const DASHBOARD = ['/admin/header-footer', '/admin/homepage', '/admin/settings', '/admin', '/admin/events', '/admin/announcements', '/admin/published?sort=event', '/admin/calendar', '/admin/my-work', '/admin/published', '/admin/editors', '/admin/churches', '/admin/account', '/admin/login'];

function seed() {
  const now = Date.parse('2027-03-01T12:00:00Z');
  person('admin', 'admin'); person('editor'); person('admin2', 'admin');
  run("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('custom-x', 'Synthetic custom', 0, 1, 1, 1)");
  run("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('custom-x', 'stories.write', 'all'), ('custom-x', 'organization.manage', 'all')");
  person('custom', 'editor', 'custom-x');
  run("INSERT INTO newsletter_issues (number, date, title, created_at, updated_at) VALUES (1, '2027-02-20', '', ?, ?)", now, now);
  const church = Number(run("INSERT INTO churches (slug, name, type, visible, created_at, updated_at) VALUES ('synthetic-hill', 'Synthetic Hill', 'church', 1, ?, ?)", now, now).lastInsertRowid);
  run("INSERT INTO profile_slugs (kind, slug, profile_id) VALUES ('church', 'synthetic-hill', ?)", church);
  const story = (slug, title, date, announcement) => run("INSERT INTO stories (slug, title, dek, section, area, author, church, church_id, date, body, status, source, published_at, updated_at, draft, newsletter_issue, announcement) VALUES (?, ?, 'A synthetic summary.', 'news', 'churches', 'Pat Example', 'Synthetic Hill', ?, ?, 'Synthetic body text.', 'live', 'editor', ?, ?, 0, 1, ?)", slug, title, church, date, now, now, announcement);
  story('synthetic-story', 'Synthetic harvest story', '2027-02-21', null);
  story('synthetic-event', 'Synthetic supper', '2027-02-22', JSON.stringify({ kind: 'event', eventDate: '2027-03-10', location: 'Hall', links: [] }));
}

/** Built assets carry a hash of their own code, which changed; nothing else may. */
const same = (s) => withoutEntranceScript(withoutSearchDetails(s)).replace(/("generated":\s*)"[^"]*"/g, '$1""').replace(/(\/_astro\/[^"' )]*?)\.[A-Za-z0-9_-]{8}\.(js|css)/g, '$1.$2').replaceAll(`localhost:${OLD_PORT}`, `localhost:${PORT}`);
/** The dashboard: also without its new menu link, stylesheets and the dashboard's own script names. */
// Issue #260 adds one menu entry, the Style guide screen.
// Issue #296 added one menu link, Features.
// Issue #282 part two changed this screen on purpose: more designs, "Add a part", the signed-in person in the form and a
// larger stylesheet. Exactly those are set aside; the block rows and buttons must still read the same.
const homeScreen = (s) => s.replace(/<link rel="stylesheet" href="\/_astro\/homepage[^"]*"\s*\/?>/g, '')
  .replace(/<fieldset class="homepage-designs"[\s\S]*?<\/fieldset>/, '').replace(/<details class="homepage-parts"[\s\S]*?<\/details>/, '')
  .replace(/(name="version" value="\d+"\s*\/?>\s*)<input type="hidden" name="page_user" value="\d+"\s*\/?>/, '$1')
  // The unseen first button (Enter saves nothing), the two messages the script shows, and Save layout repeated at the end.
  .replace(/<button class="layout-default"[\s\S]*?<\/button>\s*<p class="homepage-unsaved" role="status" data-typed[\s\S]*?<\/p>\s*<div class="admin-error" role="alert" data-send-lost[\s\S]*?<\/div>/, '')
  .replace(/<div class="homepage-actions homepage-actions-end"[\s\S]*?<\/div>/, '');
const sameAdmin = (s) => same(s).replace(/name="seen" value="[\w-]{22}"/g, 'name="seen"') // a mark of what was shown, which now counts a person's conferences
  .replace(/<option value="communicator">[^<]*<\/option>/g, '') // an earlier release lists the role this one keeps back while conferences are off (issue #267)
  .replace(/<option value="magazine\.(view|manage)">[^<]*<\/option>/g, '') // issue #269: two new permissions to give
  .replace(/<option value="design\.(use|manage)">[^<]*<\/option>/g, '') // issue #273: the same for Studio
  .replace(/<option value="audience\.view"[^>]*>[^<]*<\/option>/g, '') // issue #279: the same for visitor numbers
  .replace(/<option value="audience\.links"[^>]*>[^<]*<\/option>/g, '') // issue #280: and campaign links
  .replace(/<option value="searchconsole\.view"[^>]*>[^<]*<\/option>/g, '') // issue #281: and Google search words
  .replace(/<option value="newsletter\.(?:edit|draft)"[^>]*>[^<]*<\/option>/g, '') // issue #275: and email editions
  .replace(/<option value="social\.(edit|post)"[^>]*>[^<]*<\/option>/g, '') // issues #277, #284: and social posts
  .replace(/<option value="family\.manage">Family notices<\/option>/g, '').replace(/<option value="search\.manage">Reader search<\/option>/g, '').replace(/<option value="groups\.manage">Conferences and groups<\/option>/g, '').replace(/<option value="google\.manage">Google and sharing<\/option>/g, '').replace(/<li><a href="\/admin\/google" title="Google and sharing"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/g, '').replace(/<li><a href="\/admin\/style-guide" title="Style guide"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/g, '').replace(/<li><a href="\/admin\/search" title="Reader search"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/g, '').replace(/<li><a href="\/admin\/features" title="Features"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/g, '').replace(/<li><a href="\/admin\/organization"[^>]*>(?:(?!<\/li>)[\s\S])*<\/li>/g, '')
  .replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '').replace(/<link rel="stylesheet"[^>]*>/g, '').replace(/<script\b[^>]*src="[^"]*"[^>]*><\/script>/g, '').replace(/<script type="module">[\s\S]*?<\/script>/g, '').replace(/data-astro-cid-\w+(="true")?/g, '').replace(/\s+/g, ' ').replace(/> </g, '><');

async function compare(old) {
  run('PRAGMA wal_checkpoint(TRUNCATE)');
  fs.cpSync(dataDir, oldDir, { recursive: true });
  if (!check2('the earlier release starts', await start(old, OLD_PORT, oldDir))) return;
  for (const url of PUBLIC) {
    const a = await get(url), b = await get(url, null, { base: OLD });
    check(`nothing saved: ${url} is byte for byte what it was`, a.status === b.status && same(a.text) === same(b.text), `${a.status}/${b.status} ${diff(same(a.text), same(b.text))}`);
  }
  const bearer = { headers: { Authorization: 'Bearer synthetic-publish-' + 'p'.repeat(32) } };
  const [sa, sb] = await Promise.all([BASE, OLD].map(async (base) => same(await (await fetch(`${base}/api/stories`, bearer)).text())));
  check('nothing saved: /api/stories is byte for byte what it was', sa === sb && sa.includes('synthetic-story'), diff(sa, sb));
  for (const url of DASHBOARD) {
    const who = url === '/admin/login' ? null : 'admin';
    const a = await get(url, who), b = await get(url, who, { base: OLD });
    const view = url === '/admin/homepage' ? (t) => homeScreen(sameAdmin(t)) : sameAdmin;
    check(`nothing saved: ${url} reads as it did`, a.status === b.status && view(a.text) === view(b.text), `${a.status}/${b.status} ${diff(view(a.text), view(b.text))}`);
  }
}
const check2 = (name, ok) => { check(name, ok, logs.slice(-5).join('')); return ok; };

/** Every email builder of one checkout, with fixed input. */
async function builders(root) {
  const vite = await createServer({ root, configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  const E = await vite.ssrLoadModule('/src/lib/email.ts');
  const link = 'https://stories.example.test/x';
  return {
    vite,
    all: () => [
      E.buildConfirmEmail('A title', link), E.buildSubmissionNotice('A title', 'Synthetic Hill', link), E.buildSubmissionNotice('A title', '', link, true, 'event'),
      E.buildBatchNotice([{ id: 1, title: 'One' }, { id: 2, title: 'Two' }], link), E.buildPublishedEmail('A title', link), E.buildInviteEmail('Synthetic admin', link),
      E.buildBackupAlert(50, 'a synthetic error', link), E.buildBackupAlert(null, null, link), E.buildWorkflowEmail('review', 'A title', link),
      E.buildSummaryEmail([{ name: 'Sent for review', lines: [{ title: 'One', link }] }], true, link),
    ],
  };
}

/** A public form submission, its confirmation and the editors' notices, as sent by the server at `base`. */
async function submit(base, title) {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ name: 'Riley Sample', email: 'riley@e2e-mail.com', church: 'Synthetic Hill', section: 'news', area: 'churches', title, body: 'Synthetic story text for the organization test. '.repeat(6), consent: 'yes', website: '', t: Date.now() - 20_000 })) fd.append(k, String(v));
  const from = mails.length;
  const r = await fetch(`${base}/api/submit`, { method: 'POST', headers: { Origin: BASE, Accept: 'application/json' }, body: fd });
  for (let i = 0; i < 60 && mails.length < from + 4; i++) await sleep(100);
  await sleep(300);
  return { status: r.status, sent: mails.slice(from).sort((a, b) => String(a.to).localeCompare(String(b.to))) };
}
const mailText = (list) => JSON.stringify(list.map(({ from, to, subject, text, html, reply_to }) => ({ from, to, subject, text, html, reply_to }))).replace(/([?&]t=)[^"\\ &]+/g, '$1X').replace(/drafts\/\d+/g, 'drafts/N');

let browser;
try {
  await new Promise((r) => mailServer.listen(MAIL_PORT, r));
  db = openDatabase(dataDir);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1'); // before any server: no archive stories
  seed();
  if (!(await start(ROOT, PORT, dataDir))) throw new Error('the server did not start: ' + logs.join(''));
  check('migration 065 is applied, the row is absent and administrators hold the permission', !!one("SELECT 1 FROM schema_migrations WHERE name = '065_organization.sql'") && version() === 0 && !!one("SELECT 1 FROM role_permissions WHERE role_id = 'admin' AND permission = 'organization.manage'"));

  section('nothing saved: the same as the release before');
  const old = release(process.env.BASE_REF || 'origin/main');
  if (!old) console.log('SKIP  comparing with the earlier release: it is not in this checkout');
  else {
    await compare(old);
    process.env.DATA_DIR = dataDir;
    delete process.env.EMAIL_REPLY_TO;
    const was = await builders(old), is = await builders(ROOT);
    const a = JSON.stringify(is.all()), b = JSON.stringify(was.all());
    check('nothing saved: every email builder says what it did', a === b, diff(a, b));
    await was.vite.close(); await is.vite.close();
    const mine = await submit(BASE, 'Synthetic form story'), theirs = await submit(OLD, 'Synthetic form story');
    check('nothing saved: a submission sends the very same emails', mine.status === 200 && mine.sent.length >= 3 && mailText(mine.sent) === mailText(theirs.sent), `${mine.status} ${mine.sent.length}/${theirs.sent.length} ${diff(mailText(mine.sent), mailText(theirs.sent))}`);
    await stop(OLD_PORT);
  }

  section('who, refused values, conflicts');
  let r = await get('/admin/organization', 'admin');
  check('the screen shows the defaults and every field', r.status === 200 && Object.entries(DEFAULTS).every(([k, v]) => r.text.includes(`id="org-${k}"`) && r.text.includes(escape(v))) && r.text.includes('<option value="Pacific/Auckland"') && r.text.includes('name="page_user"'));
  check('an anonymous visitor is sent to sign in', (await get('/admin/organization')).status === 302);
  for (const who of ['editor', 'custom']) check(`${who}: the screen and saving are refused`, (await get('/admin/organization', who)).status === 403 && (await save({ name: 'Nope' }, { who })).status === 403 && version() === 0);
  check('a wrong Origin is refused', (await save({ name: 'Nope' }, { origin: 'https://evil.example' })).status === 403 && version() === 0);
  check('another person’s open page is refused', (await save({ name: 'Nope' }, { pageUser: P.editor.id })).status === 409 && version() === 0);
  check('saving nothing new writes no row', (await save({})).loc === '/admin/organization?n=unchanged' && version() === 0);
  for (const [why, over] of [
    ['an empty name', { name: '   ' }], ['a name too long', { name: 'x'.repeat(41) }], ['a newline', { tagline: 'one\ntwo' }], ['a control character', { publisher: 'a\u0007b' }], ['a right-to-left override', { name: 'ab\u202Ecd' }],
    ['an http address', { publisherUrl: 'http://example.org' }], ['a javascript address', { publisherUrl: 'javascript:alert(1)' }], ['an address with a password', { publisherUrl: 'https://a:b@example.org' }], ['an address with no dot', { publisherUrl: 'https://localhost' }],
    ['not an email', { contactEmail: 'a@b' }], ['two emails', { contactEmail: 'a@example.org,b@example.org' }], ['an email with a header', { contactEmail: 'a@example.org\nBcc: x@example.org' }],
    ['a dashboard address', { publisherUrl: 'https://example.org/admin/x' }], ['an API address', { publisherUrl: 'https://example.org/api/about' }], ['an unknown time zone', { timeZone: 'Mars/Base' }], ['an empty word for the organization', { orgWord: ' ' }], ['a word with markup', { orgWord: '<b>union</b>' }], ['a word with digits', { orgWord: 'union 2' }], ['a word too long', { orgWord: 'u'.repeat(31) }], ['an area too long', { areaServed: 'a'.repeat(41) }], ['an area with a newline', { areaServed: 'one\ntwo' }], ['an empty place', { placeOne: '' }], ['a place too long', { placeMany: 'y'.repeat(31) }],
  ]) { const res = await save(over); check('refused: ' + why, res.status === 400 && version() === 0 && /role="alert"/.test(res.text), String(res.status)); }
  check('the two new details are labelled, the area not required', /id="org-areaServed"[^>]*>/.test((await get('/admin/organization', 'admin')).text) && !/<input[^>]*id="org-areaServed"[^>]*required/.test((await get('/admin/organization', 'admin')).text) && /<input[^>]*id="org-orgWord"[^>]*required/.test((await get('/admin/organization', 'admin')).text));
  r = await save({ name: 'Harbor News', tagline: '' });
  check('a refused save keeps what was typed and names the field', r.text.includes('value="Harbor News"') && /id="org-tagline"[^>]*aria-invalid="true"/.test(r.text));

  r = await save({ tagline: 'First synthetic tagline' });
  check('a save is version 1, audited by field names only', r.loc === '/admin/organization?n=saved' && version() === 1 && JSON.parse(one("SELECT detail FROM audit_log WHERE action = 'organization.update'").detail).fields.join() === 'tagline' && !JSON.stringify(q('SELECT * FROM audit_log')).includes('First synthetic'), r.loc);
  r = await save({ name: 'Typed Name' }, { ver: 0, who: 'admin2', was: DEFAULTS });
  check('a stale save is a 409 that saves nothing, shows what is saved beside what was typed and keeps the other change', r.status === 409 && version() === 1 && r.text.includes('value="Typed Name"') && r.text.includes('value="First synthetic tagline"') && /Saved now: <strong[^>]*>IMConnected</.test(r.text) && r.text.includes('name="version" value="1"'), String(r.status));
  await save({ tagline: DEFAULTS.tagline });
  const big = await post('/admin/organization', { version: String(version()), page_user: String(P.admin.id), name: 'x'.repeat(20_000) });
  check('a form that is too large is refused in words', big.status === 400 && big.text.includes('too large'), String(big.status));

  // Replies may go to the contact email, so a new one needs a fresh second factor; nothing else on the screen does.
  const freshAt = (ms) => run('UPDATE sessions SET fresh_at = ? WHERE user_id = ?', ms, P.admin.id);
  const SECRET_32 = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  process.env.AUTH_SECRET = AUTH_SECRET;
  const quick = await createServer({ configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  const { encryptSecret } = await quick.ssrLoadModule('/src/lib/auth/secret.ts');
  run('INSERT INTO totp_credentials (user_id, secret_enc, confirmed_at, created_at) VALUES (?, ?, 1, 1)', P.admin.id, encryptSecret(SECRET_32));
  await quick.close();
  freshAt(Date.now() - 3_600_000);
  let v = version();
  check('without a fresh factor the screen does not ask for one', !(await get('/admin/organization', 'admin')).text.includes('name="code"'));
  check('other details save without it', (await save({ tagline: 'Second synthetic tagline' })).status === 303 && version() === v + 1);
  await save({ tagline: DEFAULTS.tagline });
  v = version();
  r = await save({ contactEmail: 'new-desk@harbor.example.org', name: 'Kept Name' });
  check('a new contact email asks for a code, saves nothing and keeps what was typed', r.status === 401 && version() === v && r.text.includes('name="code"') && r.text.includes('name="assertion"') && r.text.includes('value="new-desk@harbor.example.org"') && r.text.includes('value="Kept Name"'), String(r.status));
  check('a wrong code is refused', (await save({ contactEmail: 'new-desk@harbor.example.org', code: '000000' })).status === 401 && version() === v);
  const totp = new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(SECRET_32) }).generate();
  const jar = await fetch(`${BASE}/admin/organization`, { method: 'POST', redirect: 'manual', headers: { Cookie: `__Host-imc_session=${P.admin.token}`, Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...DEFAULTS, contactEmail: 'new-desk@harbor.example.org', version: String(v), page_user: String(P.admin.id), code: totp }) });
  P.admin.token = /__Host-imc_session=([^;]+)/.exec(jar.headers.getSetCookie().join())?.[1] ?? P.admin.token;
  check('with a code it is saved', jar.status === 303 && version() === v + 1 && JSON.parse(one('SELECT config FROM organization_settings WHERE id = 1').config).contactEmail === 'new-desk@harbor.example.org', String(jar.status));
  await save({ contactEmail: DEFAULTS.contactEmail });

  section('the area served and the word, saved');
  r = await save({ areaServed: '' });
  check('the area may be saved empty, audited by its name only', r.loc === '/admin/organization?n=saved' && JSON.parse(one('SELECT config FROM organization_settings').config).areaServed === '' && JSON.parse(one("SELECT detail FROM audit_log WHERE action = 'organization.update' ORDER BY id DESC LIMIT 1").detail).fields.join() === 'areaServed', r.loc);
  const older = { ...JSON.parse(one('SELECT config FROM organization_settings').config), version: String(version()), page_user: String(P.admin.id), tagline: 'From an older tab' };
  delete older.areaServed; delete older.orgWord;
  r = await post('/admin/organization', older);
  check('a form opened before the fields existed keeps what is saved', r.status === 303 && JSON.parse(one('SELECT config FROM organization_settings').config).areaServed === '' && JSON.parse(one('SELECT config FROM organization_settings').config).orgWord === 'conference', String(r.status));
  r = await save({ areaServed: 'Typed Area' }, { ver: 0, who: 'admin2', was: DEFAULTS });
  check('a conflict says an empty saved area in words', r.status === 409 && /Saved now: <strong[^>]*>\(empty\)</.test(r.text) && r.text.includes('value="Typed Area"'), String(r.status));
  await save({ areaServed: DEFAULTS.areaServed, tagline: DEFAULTS.tagline });

  section('every place follows, and hostile text');
  const before = (await get('/')).text; // primes the page cache
  await save(MADE_UP);
  const after = (await get('/')).text;
  check('the cached home page follows at once', before !== after && titleOf(after) === `${MADE_UP.name} — ${MADE_UP.tagline}`, titleOf(after));
  const OLD_WORDS = /IMConnected(?! Studio)|Iowa-Missouri|communication@imsda\.org|imsda\.org|Stories of faith in action across|Iowa \+ Missouri|Iowa and Missouri/;
  for (const url of PUBLIC.filter((u) => !u.startsWith('/api/'))) {
    const page = (await get(url)).text;
    const left = OLD_WORDS.exec(page.replace(/https:\/\/stories\.imadventist\.org/g, ''));
    check(`${url} says the new organization everywhere`, !left && page.includes(MADE_UP.name), left ? page.slice(left.index - 120, left.index + 80) : titleOf(page));
    if (url.endsWith('/') && url !== '/confirm/') check(`${url} has the new name in its title and meta tags`, titleOf(page).includes(MADE_UP.name) && metaOf(page, 'og:site_name') === MADE_UP.name && !OLD_WORDS.test(metaOf(page, 'description')), titleOf(page));
  }
  for (const url of [...PUBLIC.filter((u) => u !== '/api/churches'), '/admin/header-footer', '/admin/homepage']) {
    const page = (await get(url, url.startsWith('/admin') ? 'admin' : null)).text;
    const left = leftover(url === '/api/navigation' ? JSON.stringify(JSON.parse(page).chrome) + (JSON.parse(page).sections ?? []).map((s) => s.blurb).join() : page);
    check(`a union with an area: no fixed Iowa, Missouri or conference on ${url}`, !left, left);
  }
  const words = async (url, who) => textOf((await get(url, who)).text);
  let t = await words('/');
  check('the home page speaks of the union and the area', ['The union story magazine', 'From around our union', 'All union news', 'Across the Union'].every((w) => t.includes(w)) && /\d campus, school or club across Sample Coast and Isles/.test(t) && (await get('/')).text.includes('data-chrome="edition">Sample Coast and Isles<'), t.slice(0, 600));
  check('search, announcements and the campus list say the area and the word', (await words('/search/')).includes('stories of faith from across Sample Coast and Isles.') && metaOf((await get('/announcements/')).text, 'description') === 'Community announcements, event invitations and flyers from across Sample Coast and Isles.' && metaOf((await get('/churches/')).text, 'description').endsWith('clubs across the union.'), metaOf((await get('/churches/')).text, 'description'));
  t = await words('/admin/header-footer', 'admin');
  check('section descriptions nobody wrote say it, on their pages and the built one', (await words('/news/')).includes('What’s happening in our union, campuses, schools and camp.') && metaOf((await get('/features/')).text, 'description').endsWith('from across the union.') && (await words('/search/')).includes('voices from across the union.'), metaOf((await get('/features/')).text, 'description'));
  check('the header and footer screen says it', t.includes('Show the union strip') && t.includes('Union strip text') && t.includes('the union name in it links to the union site'));
  check('the home page layout screen says it', (await words('/admin/homepage', 'admin')).includes('Across the Union'));

  await save({ orgWord: 'magazine', areaServed: '' });
  for (const url of PUBLIC.filter((u) => u !== '/api/churches')) {
    const page = (await get(url)).text;
    const left = leftover(url === '/api/navigation' ? JSON.stringify(JSON.parse(page).chrome) + (JSON.parse(page).sections ?? []).map((s) => s.blurb).join() : page);
    const broken = /across\s*[.,<"]|from across\s*[.<"]|data-chrome="edition">\s*<|\s,\s|magazine story magazine/.exec(page.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ''));
    check(`a magazine with no area reads cleanly on ${url}`, !left && !broken, left || broken?.input.slice(broken.index - 100, broken.index + 40));
  }
  t = await words('/');
  check('no area: the count line, the header and the line over the headline', /\d campus, school or club(?! across)/.test(t) && t.includes('The story magazine') && t.includes('Across the Magazine') && !(await get('/')).text.includes('data-chrome="edition"') && !(await get('/search/')).text.includes('data-chrome="edition"'), t.slice(0, 600));
  check('no area or another area: the submit form’s example names no town', (await get('/submit/')).text.includes('e.g. Local campus hosts community health fair') && !(await get('/submit/')).text.includes('Des Moines'));
  check('no area: search and announcements', (await words('/search/')).includes('voices and stories of faith.') && metaOf((await get('/announcements/')).text, 'description') === 'Community announcements, event invitations and flyers.');
  check('no area: the navigation API has an empty edition', JSON.parse((await get('/api/navigation')).text).chrome.header.edition === '');
  await save(MADE_UP);

  const feed = JSON.parse((await get('/stories.json')).text), rss = (await get('/rss.xml')).text;
  check('feeds carry the name and keep their shape and version', feed.title === MADE_UP.name && feed.version === 1 && Object.keys(feed).join() === 'version,title,home,generated,stories' && rss.includes(`<title>${MADE_UP.name}</title>`) && rss.includes(MADE_UP.description), Object.keys(feed).join());
  const nav = JSON.parse((await get('/api/navigation')).text);
  check('the header and footer wording that was still the default follows', nav.chrome.header.strip === MADE_UP.publisher && nav.chrome.footer.intro === `${MADE_UP.tagline}. A publication of the ${MADE_UP.publisher}.` && nav.chrome.footer.copyright === MADE_UP.publisher && nav.chrome.org.publisherUrl === MADE_UP.publisherUrl && JSON.stringify(nav.chrome.footer.involved.links).includes('mailto:desk@harbor.example.org'), JSON.stringify(nav.chrome));
  const listing = (await get('/churches/')).text, form = (await get('/submit/')).text, search = (await get('/search/')).text;
  check('“Church” follows as a label; addresses stay', titleOf(listing).startsWith('Campuses and schools') && listing.includes('<h1') && textOf(listing).includes('Campuses and schools') && textOf(form).includes('Campus, school or club') && search.includes('A topic, campus or person') && listing.includes('href="/churches/synthetic-hill/"'), titleOf(listing));
  const entries = textOf((await get('/admin/churches', 'admin')).text), inbox = (await get('/admin', 'admin')).text;
  check('the Type menu says it too', entries.includes('Campus School Club') || /<option value="church"[^>]*>Campus</.test((await get('/admin/churches', 'admin')).text));
  check('the dashboard says it too', entries.includes('Campuses and schools') && inbox.includes(`<strong>${MADE_UP.name}</strong>`) && inbox.includes('data-place-one="Campus"'), `${entries.slice(0, 200)} | ${/adm-brand-text.{0,80}/.exec(inbox)?.[0]} | ${/<body[^>]*>/.exec(inbox)?.[0]}`);
  run('UPDATE users SET new_dashboard = 1 WHERE id = ?', P.admin.id);
  const help = textOf((await get('/admin/help', 'admin')).text);
  run('UPDATE users SET new_dashboard = 0 WHERE id = ?', P.admin.id);
  check('Help says the new words and time zone', help.includes('Give a campus or school its own page') && help.includes('choose a day and time (New Zealand Time)') && !/Central Time|\bchurch/i.test(help), /.{40}(?:Central Time|church).{20}/i.exec(help)?.[0]);
  check('the home page counts places in their new word', /\d campus, school or club across/.test((await get('/')).text));
  check('the submit form counts today in the new zone', form.includes(`timeZone: '${MADE_UP.timeZone}'`));
  let m = await submit(BASE, 'Synthetic harbor story');
  check('emails say the new organization', m.status === 200 && m.sent.length >= 3 && m.sent.every((x) => !OLD_WORDS.test(`${x.subject}${x.text}${x.html}`)) && m.sent.some((x) => x.subject === `Please confirm your ${MADE_UP.name} story`) && m.sent.some((x) => x.text.includes('Campus: Synthetic Hill')), JSON.stringify(m.sent.map((x) => x.subject)));

  // Saved header and footer words stay; default ones follow.
  const headerForm = async () => {
  const chrome = await get('/admin/header-footer', 'admin');
  const fields = {};
  for (const x of chrome.text.matchAll(/<input[^>]*>/g)) { const n = /name="([^"]+)"/.exec(x[0])?.[1]; if (!n) continue; if (/type="checkbox"/.test(x[0])) { if (/\schecked/.test(x[0])) fields[n] = 'on'; } else fields[n] = (/value="([^"]*)"/.exec(x[0])?.[1] ?? '').replace(/&amp;/g, '&'); }
  for (const x of chrome.text.matchAll(/<textarea[^>]*name="([^"]+)"[^>]*>([^<]*)</g)) fields[x[1]] = x[2];
  for (const x of chrome.text.matchAll(/<select[^>]*name="([^"]+)"[\s\S]*?<\/select>/g)) fields[x[1]] = /<option value="([^"]*)" selected/.exec(x[0])?.[1] ?? /<option value="([^"]*)"/.exec(x[0])?.[1] ?? '';
  return { ...fields, action: 'save' };
  };
  const fields = { ...(await headerForm()), f_copyright: 'My own synthetic copyright', version: '0' };
  r = await post('/admin/header-footer', fields);
  check('(setup) a header and footer save with one own wording', r.status === 200 || r.status === 303, String(r.status));
  await save({ publisher: 'Southern Harbor District' });
  let home = (await get('/')).text;
  check('after another change the saved own words stay and the default words follow', home.includes('My own synthetic copyright') && home.includes('A publication of the') && home.includes('Southern Harbor District') && !home.includes('>Northern Harbor District</'), home.slice(home.indexOf('<footer'), home.indexOf('<footer') + 900));

  // A label hidden by hand stays hidden, even when a save happens while the built-in one is empty too.
  const edition = async () => JSON.parse((await get('/api/navigation')).text).chrome.header.edition;
  await post('/admin/header-footer', { ...(await headerForm()), h_edition: '' });
  const hidden = await edition();
  await save({ areaServed: '' });
  r = await post('/admin/header-footer', { ...(await headerForm()), f_copyright: 'Another synthetic copyright' });
  await save({ areaServed: 'Ohio' });
  check('an edition label hidden by hand stays hidden when the area comes back', hidden === '' && r.status < 400 && (await edition()) === '' && (await get('/')).text.includes('Another synthetic copyright'), `${r.status} ${hidden} ${await edition()}`);
  await post('/admin/header-footer', { ...(await headerForm()), h_edition: 'Ohio' });
  await save({ areaServed: 'Sample Coast' });
  check('...and one put back as the area goes on following it', (await edition()) === 'Sample Coast', await edition());

  const HOSTILE = { name: `<x>"&' $1</script>`, tagline: '<img src=x onerror=alert(1)> {name}', description: '"><script>alert(2)</script>', publisher: '</script><b>Pub</b> $&', placeOne: '<i>Spot</i>', placeMany: '<i>Spots</i>' };
  r = await save(HOSTILE);
  check('(setup) hostile text is saved as plain text', r.loc === '/admin/organization?n=saved', String(r.status));
  for (const url of [...PUBLIC.filter((u) => !u.startsWith('/api/') && u !== '/stories.json'), '/admin', '/admin/organization', '/admin/churches']) {
    const page = (await get(url, url.startsWith('/admin') ? 'admin' : null)).text;
    check(`hostile text is escaped on ${url}`, !/<x>|<img src=x|<script>alert\(|<b>Pub<\/b>|<i>Spot/i.test(bare(page)), bare(page).slice(Math.max(0, bare(page).search(/<x>|<img src=x|<script>alert\(|<b>Pub|<i>Spot/i) - 100)).slice(0, 180));
  }
  const story = (await get('/stories/synthetic-story/')).text;
  const ld = [...story.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((x) => JSON.parse(x[1]));
  check('structured data stays one well formed block with the publisher as typed', ld.some((x) => x.publisher?.name === HOSTILE.publisher), JSON.stringify(ld).slice(0, 300));
  m = await submit(BASE, 'Synthetic hostile story');
  check('email headers stay one line and the HTML is escaped', m.sent.length >= 3 && m.sent.every((x) => !/[\r\n]/.test(x.subject) && !/<x>|<img src=x|<b>Pub<\/b>|<i>Spot/.test(x.html)), JSON.stringify(m.sent.map((x) => x.subject)));
  await save(MADE_UP);

  section('the server’s own email settings still win');
  await start(ROOT, PORT, dataDir, { EMAIL_REPLY_TO: 'server@example.test' });
  m = await submit(BASE, 'Synthetic reply story');
  check('EMAIL_FROM and EMAIL_REPLY_TO win over the contact email', m.sent.length >= 3 && m.sent.every((x) => x.from === 'Synthetic <noreply@example.test>' && JSON.stringify(x.reply_to).includes('server@example.test')), JSON.stringify(m.sent[0]));
  await start(ROOT, PORT, dataDir);
  m = await submit(BASE, 'Synthetic contact story');
  check('without them replies go to the contact email', m.sent.length >= 3 && m.sent.every((x) => JSON.stringify(x.reply_to).includes(MADE_UP.contactEmail)), JSON.stringify(m.sent[0]?.reply_to));

  section('time zones');
  // 2027-03-09 20:00Z is March 9 in Chicago and March 10 in Auckland.
  run('UPDATE organization_settings SET config = ?, version = version + 1', JSON.stringify(DEFAULTS));
  run("UPDATE stories SET announcement = ?, rev = rev + 1 WHERE slug = 'synthetic-event'", JSON.stringify({ kind: 'event', eventDate: '2027-03-09', location: 'Hall', links: [] }));
  const then = Date.parse('2027-03-09T19:59:00Z');
  run('UPDATE sessions SET created_at = ?, last_seen_at = ?, fresh_at = ?, expires_at = ?', then, then, then, then + 30 * 86_400_000);
  await start(ROOT, PORT, dataDir, { TEST_NOW: '2027-03-09T20:00:00Z' });
  const spotlight = async () => /class="event-spotlight/.test((await get('/')).text);
  const created = await post('/api/admin/drafts/new', {});
  const id = Number(/drafts\/(\d+)/.exec(created.loc)?.[1]);
  const row = () => one('SELECT * FROM drafts WHERE id = ?', id);
  check('today’s event shows for Chicago; a new draft takes today’s date', (await spotlight()) && row().date === '2027-03-09', row().date);
  await post(`/api/admin/drafts/${id}/save`, { version: row().updated_at, title: 'Synthetic scheduled', dek: 'A synthetic summary.', section: 'news', area: 'churches', author: 'Pat Example', church: '', date: '2027-03-09', body: 'Synthetic story text to schedule.' });
  await post(`/api/admin/drafts/${id}/schedule`, { version: row().updated_at, publish_at: '2027-03-20T09:30' });
  check('(setup) a publish is scheduled for 9:30 in Chicago', row().publish_at === Date.parse('2027-03-20T14:30:00Z'), String(row().publish_at));
  const zoned = await post(`/api/admin/drafts/${id}/schedule`, { version: row().updated_at, publish_at: '2027-03-21T09:30', zone: 'Pacific/Auckland' });
  check('a time typed for another zone than today’s is refused, not moved', zoned.loc.includes('e=schedule_zone') && row().publish_at === Date.parse('2027-03-20T14:30:00Z'), zoned.loc);
  run('UPDATE users SET new_dashboard = 1 WHERE id = ?', P.admin2.id);
  run("UPDATE sessions SET created_at = ?, last_seen_at = ?, expires_at = ? WHERE user_id = ?", then, then, then + 30 * 86_400_000, P.admin2.id);
  const reviewed = Number(run("INSERT INTO drafts (status, source, title, section, area, body, review_state, created_at, updated_at) VALUES ('new', 'form', 'Synthetic waiting', 'news', 'churches', 'Made-up words.', 'submitted', ?, ?)", then, then).lastInsertRowid);
  check('so does the Review screen', (await get(`/admin/review?draft=${reviewed}`, 'admin2')).text.includes('name="zone" value="America/Chicago"'));
  run('DELETE FROM drafts WHERE id = ?', reviewed);
  check('the editor posts the zone it shows', (await get(`/admin/drafts/${id}`, 'admin')).text.includes('name="zone" value="America/Chicago"'));
  run("UPDATE drafts SET due_date = '2027-03-09' WHERE id = ?", id);
  await save({ timeZone: 'Pacific/Auckland' });
  check('after the change the schedule keeps its moment and stored days do not move', row().publish_at === Date.parse('2027-03-20T14:30:00Z') && row().due_date === '2027-03-09' && row().date === '2027-03-09');
  let page = (await get(`/admin/drafts/${id}`, 'admin')).text;
  check('the editor shows the new clock time and names the new zone', page.includes('value="2027-03-21T03:30"') && page.includes('New Zealand Time') && !page.includes('Central Time') && page.includes('Mar 21, 2027'), /name="publish_at"[^>]*>/.exec(page)?.[0]);
  check('the event of March 9 is over in Auckland', !(await spotlight()));
  page = (await get('/admin/calendar?month=2027-03', 'admin')).text;
  check('the calendar says the zone and puts the schedule on its Auckland day', page.includes('Days and times are New Zealand Time.') && !page.includes('Central'), '');
  const east = await post('/api/admin/drafts/new', {});
  check('a new draft takes the organization’s day', one('SELECT date FROM drafts WHERE id = ?', Number(/drafts\/(\d+)/.exec(east.loc)?.[1])).date === '2027-03-10');
  await save({ timeZone: 'America/Chicago' });
  check('and back again: the event shows without a restart', await spotlight());
  // 7 PM on March 9 in Chicago, already March 10 by UTC: the default zone gives the Chicago day too.
  await start(ROOT, PORT, dataDir, { TEST_NOW: '2027-03-10T01:00:00Z' });
  const evening = await post('/api/admin/drafts/new', {});
  const evened = one('SELECT date FROM drafts WHERE id = ?', Number(/drafts\/(\d+)/.exec(evening.loc)?.[1]));
  check('a draft started in the evening keeps that day’s date in the default time zone', evened?.date === '2027-03-09', evened?.date);
  await stop(PORT);

  // The clock itself, straight from the modules.
  process.env.DATA_DIR = dataDir;
  const vite = await createServer({ configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  const load = (m) => vite.ssrLoadModule(`/src/lib/${m}.ts`);
  const [O, C, S, W, N, CT, St] = [await load('organization'), await load('calendar-dates'), await load('scheduled-publish'), await load('work-sql'), await load('notice-prefs'), await load('central-time'), await load('story-store')];
  const at = (iso) => Date.parse(iso);
  const zone = (z) => { run('UPDATE organization_settings SET config = ?, version = version + 1', JSON.stringify({ ...DEFAULTS, timeZone: z })); O.forgetOrganization(); };
  zone('Pacific/Auckland');
  check('Auckland: either side of midnight', W.chicagoDay(at('2027-03-09T10:59:59Z')) === '2027-03-09' && W.chicagoDay(at('2027-03-09T11:00:00Z')) === '2027-03-10' && C.dayStartMs('2027-03-10') === at('2027-03-09T11:00:00Z'));
  check('Auckland: the 25-hour and 23-hour days', C.dayStartMs('2027-04-05') - C.dayStartMs('2027-04-04') === 25 * 3_600_000 && C.dayStartMs('2027-09-27') - C.dayStartMs('2027-09-26') === 23 * 3_600_000);
  check('Auckland: a skipped time does not exist, a repeated one says which', S.chicagoLocalToMs('2027-09-26T02:30') === null && S.isChicagoGap('2027-09-26T02:30') && C.clockTime(at('2027-04-03T13:30:00Z')).endsWith('GMT+13') && CT.centralTime(at('2027-04-03T14:30:00Z')).includes('New Zealand Time (GMT+12)'), CT.centralTime(at('2027-04-03T14:30:00Z')));
  check('Auckland: a time goes there and back, quiet hours and the month follow', S.msToChicagoInput(S.chicagoLocalToMs('2027-09-26T03:30')) === '2027-09-26T03:30' && N.chicagoClock(at('2027-03-09T11:05:00Z')).minutes === 5 && St.chicagoMonthStart(at('2027-02-28T12:00:00Z')).startMs === at('2027-02-28T11:00:00Z'), String(St.chicagoMonthStart(at('2027-02-28T12:00:00Z')).startMs));
  for (const z of ['America/Chicago', 'Pacific/Auckland', 'Asia/Kathmandu', 'America/Havana', 'America/Santiago', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'UTC']) {
    zone(z);
    const bad = [];
    for (let day = '2027-01-01'; day < '2028-01-01'; day = C.addDays(day, 1)) { const s = C.dayStartMs(day); if (W.chicagoDay(s) !== day || W.chicagoDay(s - 1000) !== C.addDays(day, -1)) bad.push(day); }
    check(`${z}: every day of 2027 begins where the day before ends`, !bad.length, bad.slice(0, 3).join());
    const hours = [];
    for (let ms = at('2027-01-01T00:00:00Z'); ms < at('2028-01-01T00:00:00Z'); ms += 1_800_000) { const back = S.chicagoLocalToMs(S.msToChicagoInput(ms)); if (back === null || S.msToChicagoInput(back) !== S.msToChicagoInput(ms)) hours.push(new Date(ms).toISOString()); }
    check(`${z}: every half hour of 2027 reads back as the same clock time`, !hours.length, hours.slice(0, 3).join());
  }
  const [Rules, Chrome] = [await load('organization-rules'), await load('site-chrome')];
  for (const [typed, kept] of [['HTTPS://harbor.example.org', 'https://harbor.example.org'], ['https://Harbor.Example.org/About', 'https://harbor.example.org/About'], ['https://harbor.example.org/', 'https://harbor.example.org/']]) {
    const got = Rules.normalizeOrganization({ ...DEFAULTS, publisherUrl: typed });
    let ok = got.ok && got.value.publisherUrl === kept;
    try { const d = Chrome.defaultChrome(got.value); ok &&= JSON.stringify(Chrome.normalizeChrome(d)) === JSON.stringify(d); } catch { ok = false; }
    check(`${typed} is stored as the header and footer keep it`, ok, JSON.stringify(got));
  }
  check('a saved zone this runtime no longer lists may stay, a new one may not', Rules.normalizeOrganization({ ...DEFAULTS, timeZone: 'US/Central' }, 'US/Central').ok && !Rules.normalizeOrganization({ ...DEFAULTS, timeZone: 'US/Central' }, 'UTC').ok);
  const O2 = (over) => ({ ...DEFAULTS, ...over });
  const said = (word, text, over = {}) => Rules.placeWords(text, O2({ orgWord: word, ...over }));
  for (const [word, text, want, over] of [
    ['union', 'From around our conference', 'From around our union'], ['union', 'Across the Conference', 'Across the Union'], ['union', 'All conference news', 'All union news'], ['union', 'Conference strip text', 'Union strip text'],
    ['school', 'Stories from churches, schools and clubs across the conference, delivered to you.', 'Stories from churches, schools and clubs across the school, delivered to you.'],
    ['magazine', 'Show the conference strip', 'Show the magazine strip'], ['archdiocese', 'a conference and A conference', 'an archdiocese and An archdiocese'],
    ['School District', 'the conference; the Conference; Conference news', 'the School District; the School District; School District news'],
    ['Seventh-day Adventist union', 'From around our conference', 'From around our Seventh-day Adventist union'], ['community of churches', 'Across the Conference', 'Across the Community of Churches'],
    ['union', 'a conference', 'a union'], ['hour', 'a conference', 'an hour'], ['SDA Union', 'a conference', 'an SDA Union'], ['US mission', 'a conference', 'a US mission'], ['alliance', 'A conference', 'An alliance'],
    ['SDA Union', 'the conference', 'the SDA Union'], ['school', 'the conference church', 'the school SDA Church', { placeOne: 'SDA Church' }], ['conference', 'Across the Conference', 'Across the Conference'],
  ]) check(`${word}: “${text}”`, said(word, text, over) === want, said(word, text, over));
  check('places and the word together, one pass', said('union', 'churches across the conference', { placeOne: 'Conference Room', placeMany: 'Conference Rooms' }) === 'Conference Rooms across the union');
  check('a magazine is not said twice', Rules.storyMagazine(O2({ orgWord: 'magazine' })) === 'The story magazine' && Rules.storyMagazine(O2({ orgWord: 'union' })) === 'The union story magazine' && Rules.storyMagazine(O2({})) === 'The conference story magazine');
  check('an area ending in a full stop gets one full stop', Rules.fromAcross('Stories', O2({ areaServed: 'Washington, D.C.' })) === 'Stories from across Washington, D.C.' && Rules.fromAcross('Stories', O2({ areaServed: '' })) === 'Stories.');
  check('a row from the release before reads with the new defaults', Rules.readOrganizationRow(JSON.stringify({ name: 'Old' })).areaServed === 'Iowa and Missouri' && Rules.readOrganizationRow(JSON.stringify({ name: 'Old' })).orgWord === 'conference' && Rules.readOrganizationRow(JSON.stringify({ areaServed: '' })).areaServed === '' && Rules.readOrganizationRow(JSON.stringify({ orgWord: '' })).orgWord === 'conference');
  await vite.close();
  const real = Date.now();
  run('UPDATE sessions SET created_at = ?, last_seen_at = ?, fresh_at = ?, expires_at = ?', real, real, real, real + 10 * 86_400_000);

  section('a damaged row');
  await start(ROOT, PORT, dataDir);
  run('UPDATE organization_settings SET config = ?, version = version + 1', JSON.stringify({ name: 42, tagline: 'a\nb', publisherUrl: 'javascript:alert(1)', contactEmail: 'no', timeZone: 'Mars/Base', placeOne: 'Kept Place' }));
  await sleep(1200); // another process's write is seen within a second
  home = (await get('/')).text;
  r = await get('/admin/organization', 'admin');
  check('a bad part is its default and a good one stays', titleOf(home) === `IMConnected — ${DEFAULTS.tagline}` && !home.includes('javascript:alert') && r.status === 200 && r.text.includes('value="Kept Place"'), titleOf(home));
  run('ALTER TABLE organization_settings RENAME TO organization_settings_away');
  await sleep(1200);
  check('an unreadable table means the defaults, never an error', titleOf((await get('/')).text) === `IMConnected — ${DEFAULTS.tagline}` && (await get('/submit/')).status === 200 && (await get('/stories.json')).status === 200);
  run('ALTER TABLE organization_settings_away RENAME TO organization_settings');

  section('prerendered pages never open a database for writing');
  const empty = path.join(scratch, 'never');
  await start(ROOT, PORT, empty);
  fs.rmSync(empty, { recursive: true, force: true });
  for (const url of PRERENDERED) await get(url);
  check('asking for built pages creates no database', !fs.existsSync(path.join(empty, 'imconnected.db')));

  section('the release before on the newer database');
  await start(ROOT, PORT, dataDir);
  await save(MADE_UP);
  await stop(PORT);
  if (old) {
    check2('it starts', await start(old, OLD_PORT, dataDir));
    for (const url of ['/', '/stories/synthetic-story/', '/submit/', '/stories.json']) check(`it serves ${url} with its own fixed words`, (await get(url, null, { base: OLD })).status === 200);
    check('its dashboard opens, roles and all, and it leaves the row alone', (await get('/admin', 'admin', { base: OLD })).status === 200 && (await get('/admin/roles', 'admin', { base: OLD })).status === 200 && JSON.parse(one('SELECT config FROM organization_settings').config).name === MADE_UP.name);
    await stop(OLD_PORT);
  }

  section('only known files read the built-in values or name the time zone');
  // Each with its reason. A new file asks organization.ts instead.
  const ALLOWED = {
    'src/lib/site.ts': 'the defaults themselves',
    'src/lib/organization-rules.ts': 'turns them into the fallback for every reader',
    'src/pages/submit/index.astro': 'the built page’s script; organization-static.ts rewrites the zone as it is sent',
  };
  const code = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/[^\n]*/g, '$1');
  const found = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }).map((f) => `src/${f}`).filter((f) => /\.(ts|mjs|js|astro)$/.test(f) && !f.startsWith('src/content/'))
    .filter((f) => { const text = code(f); return /\bSITE\b[^;\n]*from\s+['"][^'"]*\/site(\.ts)?['"]|\bSITE\.|America\/Chicago/.test(text); });
  check('no other file does', found.every((f) => f in ALLOWED) && Object.keys(ALLOWED).every((f) => found.includes(f) || f === 'src/lib/site.ts'), found.join(' '));

  section('no fixed Iowa, Missouri or conference in the site’s own sentences');
  // Each allowed piece of text, by file, with why. A new sentence goes through placeWords()/inPlaceWords() (or fromAcross()).
  const NAMED = {
    // The groups an organization may call conferences (issue #267): the starting word, which it changes, and the names of the switch and the right.
    'src/lib/groups.ts': [/DEFAULT_WORDS = \{ word: 'Conference', plural: 'Conferences' \}/], 'src/lib/features-rules.ts': [/label: 'Conferences or groups'/],
    'src/lib/permission-catalogue.ts': [/label: 'Conferences and groups'/, /name: 'Conference communicator'/], 'src/pages/admin/groups.astro': [/Conference, Region, Campus, Edition\./],
    'src/lib/site.ts': [/'Stories of faith in action across Iowa and Missouri'/, /'Iowa-Missouri Conference of Seventh-day Adventists'/, /the Iowa-Missouri Conference of Seventh-day Adventists\.'/, /areaServed: 'Iowa and Missouri'/, /orgWord: 'conference'/, // the defaults of the organization's own details
      /What’s happening in our conference, churches, schools and camp\./, /regular voices from across the conference\./, /\{ key: 'conference', label: 'Conference' \}/], // section and category wording: the organization's own settings, /admin/sections
    'src/lib/organization-rules.ts': [/\(\[Cc\]\)onference/, /'The conference story magazine'/, /\|onference/], // the word being replaced
    'src/lib/site-chrome.ts': [/'Iowa \+ Missouri'/, /STRIP_DEFAULT = 'Iowa-Missouri Conference'/, /the conference strip'/, /'Conference strip text'/], // the default publisher's short forms; the two messages are said through inPlaceWords() on the screen
    'src/lib/homepage-layout.ts': [/label: 'Across the Conference'/], // said through inPlaceWords() on the screen
    'src/lib/organization-static.ts': [/\['Des Moines church hosts', /, /'Des Moines church hosts'/], 'src/pages/submit/index.astro': [/e\.g\. Des Moines church hosts/], // the example headline of the default area, and what replaces it
    'src/lib/auth/password.ts': [/'iowamissouri'/], // a password that is refused
    'src/lib/church-fields.ts': [/IA: 'Iowa', MO: 'Missouri'/], // state names
    'src/lib/settings-map.ts': [/words: 'organisation [^']*'/, /'conference organisation organization footer'/, /'conference union school magazine wording'/, /words: 'conference conferences group [^']*'/, /'conference region campus edition word rename'/], // words typed into settings search; never shown
    'src/lib/home-featured.ts': [/t\.includes\('conference'\)/], // which church values are not counted: a rule on data, not wording
    'src/pages/admin/header-footer.astro': [], 'src/styles/global.css': [/\.conference-strip/g], 'src/components/Header.astro': [/conference-strip/g],
  };
  // Whole-line comments first: one may hold "/*" (a path such as /media/*), which must not swallow the code after it.
  const bare2 = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/^[ \t]*\/\/[^\n]*/gm, '').replace(/(^|[\s{(,;])\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, '$1').replace(/([;,{})]\s*)\/\/ [^\n]*/g, '$1')
    .replace(/(?:inPlaceWords|placeWords)\(\s*'(?:[^'\\\n]|\\.)*'/g, '');
  const bad = [];
  for (const f of fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }).map((x) => `src/${x}`)) {
    if (!/\.(ts|mjs|js|astro|css)$/.test(f) || f.startsWith('src/content/')) continue;
    let t = bare2(f);
    // Each allowed piece once, unless it is marked for all.
    for (const re of NAMED[f] ?? []) t = t.replace(re, '');
    for (const line of t.split('\n')) if (/iowa|missouri|des moines|\bconferences?\b/i.test(line)) bad.push(`${f}: ${line.trim().slice(0, 140)}`);
  }
  check('no other sentence names them', !bad.length, '\n  ' + bad.join('\n  '));

  if (SHOTS) {
    section('screenshots');
    fs.mkdirSync(SHOTS, { recursive: true });
    const { chromium } = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'node_modules') + '/')('playwright');
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
    await start(ROOT, PORT, dataDir);
    run("UPDATE stories SET announcement = ?, rev = rev + 1 WHERE slug = 'synthetic-event'", JSON.stringify({ kind: 'event', eventDate: '2099-03-09', location: 'Hall', links: [] }));
    for (const width of [320, 390, 768, 1280]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      await context.addCookies([{ name: '__Host-imc_session', value: P.admin.token, domain: 'localhost', path: '/', secure: true, httpOnly: true }]);
      const tab = await context.newPage();
      for (const [name, url] of [['screen', '/admin/organization'], ['home', '/'], ['story', '/stories/synthetic-story/'], ['submit', '/submit/']]) {
        await tab.goto(BASE + url, { waitUntil: 'networkidle' });
        const wide = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        check(`${url} fits at ${width}px`, wide <= 0, String(wide));
        if (width === 390 || width === 1280) await tab.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: true });
      }
      await tab.goto(BASE + '/admin/organization', { waitUntil: 'networkidle' });
      const small = await tab.evaluate(() => [...document.querySelectorAll('.org-form input:not([type=hidden]), .org-form select, .org-form textarea, .org-form button')].filter((e) => e.getBoundingClientRect().height < 44).length);
      check(`every control is at least 44px tall at ${width}px`, small === 0, String(small));
      // Another save lands while this form is open.
      await save({ tagline: `Changed elsewhere ${width}` });
      await tab.fill('#org-name', 'Typed While Stale');
      await Promise.all([tab.waitForLoadState('networkidle'), tab.press('#org-name', 'Enter')]);
      await tab.waitForSelector('.org-saved');
      if (width === 390 || width === 1280) await tab.screenshot({ path: path.join(SHOTS, `conflict-${width}.png`), fullPage: true });
      await context.close();
    }
  }
} catch (err) {
  fails++;
  console.log('FAIL  stopped: ' + (err?.stack || err));
  console.log(logs.slice(-15).join(''));
} finally {
  await browser?.close();
  for (const port of [...servers.keys()]) await stop(port);
  mailServer.close();
  db?.close();
  if (!process.env.KEEP) fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
