#!/usr/bin/env node
// The Content list (issue #251) against the BUILT server: for every role the list is what the current lists show that
// person, put together, one row for each work; counts equal rows; filters and sorts match a plain JavaScript model;
// hostile addresses, paging, the way back, bulk mixes, 2,000 items, no JavaScript, widths, keyboard and the see-as view.
// Throwaway DATA_DIR, synthetic data only, no network.
//   npm run build
//   node scripts/test-content-list.mjs      # from the repo root; PORT (default 13550)
// Browser checks need Playwright: PLAYWRIGHT_ROOT (default /opt/node-tools), CHROMIUM_PATH. SHOTS=<folder> saves screenshots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 13550);
const BASE = `http://localhost:${PORT}`;
const AUTH_SECRET = 'synthetic-content-list-' + 's'.repeat(40);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-content-'));
const dataDir = path.join(scratch, 'data');
let passes = 0, fails = 0, db;
const servers = [], logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const add = (sql, ...a) => Number(run(sql, ...a).lastInsertRowid);
const sha = (v) => createHash('sha256').update(v).digest('hex');
const unescape = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// ---------- data ----------
const P = {};
const DAY = 86400000;
function session(id) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', sha(token), id, now, now, now + DAY, now);
  return token;
}
function person(key, { role = 'editor', access = 'contributor', sections = [], roleId = null, extras = [] } = {}) {
  const now = Date.now();
  const id = add('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', `${key}@synthetic.invalid`, `Synthetic ${key}`, role, access, 'active', now, now, now);
  if (roleId) run('UPDATE users SET role_id = ? WHERE id = ?', roleId, id);
  for (const s of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, s);
  for (const [permission, effect, scope, ends] of extras) run('INSERT INTO user_permissions (user_id, permission, effect, scope, ends_at, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, permission, effect, scope, ends, now);
  P[key] = { id, token: session(id) };
}
function customRole(id, grants) {
  run('INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES (?, ?, 0, 1, 1, 1)', id, `Synthetic ${id}`);
  for (const [p, s] of [['stories.write', 'all'], ...grants]) run('INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES (?, ?, ?)', id, p, s);
}
const BODY = 'A made-up sample body long enough to be read.';
const SINGLES = [['stories.edit', 'all'], ['stories.publish', 'all'], ['stories.publish', 'sections'], ['stories.reject', 'all'], ['calendar.view', 'all'], ['media.use', 'all'], ['media.manage', 'all'], ['author.manage', 'all'], ['church.manage', 'all'], ['topic.manage', 'all'], ['issue.manage', 'all'], ['page.manage', 'all'], ['navigation.manage', 'all'], ['sections.manage', 'all'], ['homepage.manage', 'all'], ['chrome.manage', 'all'], ['appearance.manage', 'all'], ['backups.manage', 'all'], ['editors.view', 'all'], ['people.manage', 'all'], ['roles.manage', 'all'], ['activity.view', 'all'], ['security.manage', 'all'], ['organization.manage', 'all']];
// ---------- servers and requests ----------
async function start(root, port, dir) {
  const s = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir, SITE_URL: `http://localhost:${port}`, AUTH_SECRET, RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', NO_PROXY: 'localhost,127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.push(s);
  s.stdout.on('data', (d) => logs.push(String(d)));
  s.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { await fetch(`http://localhost:${port}/admin/login`); return true; } catch { await sleep(200); } }
  return false;
}
async function req(who, method, url, fields, { jar, origin, base = BASE, token } = {}) {
  const t = token ?? (who ? P[who].token : '');
  const cookies = [t ? `__Host-imc_session=${t}` : '', ...Object.entries(jar ?? {}).map(([k, v]) => `${k}=${v}`)].filter(Boolean).join('; ');
  const h = cookies ? { Cookie: cookies } : {};
  if (method !== 'GET') h.Origin = origin ?? base;
  let body;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(base + url, { method, headers: h, body, redirect: 'manual' });
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';'); const i = pair.indexOf('=');
    if (jar) { if (/max-age=0/i.test(c) || i === pair.length - 1) delete jar[pair.slice(0, i)]; else jar[pair.slice(0, i)] = pair.slice(i + 1); }
  }
  return { status: res.status, text: await res.text(), loc: res.headers.get('location') ?? '', cookies: res.headers.getSetCookie() };
}
const get = (who, url, o) => req(who, 'GET', url, undefined, o);
const snapshot = () => sha(JSON.stringify(q("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('sessions', 'app_state', 'sqlite_sequence') AND name NOT LIKE 'stories_fts%' ORDER BY name").map((t) => [t.name, q(`SELECT * FROM "${t.name}"`)])));
const setNew = (key, on) => run('UPDATE users SET new_dashboard = ? WHERE id = ?', on ? 1 : 0, P[key].id);

const hrefs = (html) => [...html.matchAll(/<a[^>]*?href="([^"]*)"/g)].map((m) => unescape(m[1]));
const mainOf = (html) => html.split('<main')[1]?.split('</main>')[0] ?? '';
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? unescape(m[1]) : null; };
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(Date.now());
const dayOf = (offset) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(Date.now() + offset * DAY);
const SECRET = { name: 'Sam Sample', email: 'sam.sample@synthetic.invalid', phone: '555-0100', church: 'Synthetic Submitter Chapel', note: 'synthetic private note' };

// ---------- data ----------
let stamp = 1_700_000_000_000;
function draft(title, o = {}) {
  const { by = null, s = 'news', source = 'editor', status = 'new', review = 'submitted', assignee = null, publishAt = null, error = null, kind = null, slug = null, date = '2026-03-01', issue = null, author = '', church = '', body = BODY, due = null, extra = [], submitter = false, published = false, at = null, area = null } = o;
  stamp += 1000;
  const when = at ?? stamp;
  const announcement = kind ? JSON.stringify({ kind, eventDate: kind === 'event' ? dayOf(20) : '', location: '', links: [], videoUrl: '' }) : null;
  return add(`INSERT INTO drafts (status, source, title, dek, section, area, additional_sections, body, author, church, date, slug, review_state, created_at, created_by, updated_at, assignee_id, due_date, publish_at, publish_at_by, publish_error, announcement,
      newsletter_issue, published_commit, published_at, rejected_at, submitter_name, submitter_email, submitter_phone, submitter_church)
    VALUES (?, ?, ?, 'A made-up summary.', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, status, source, title, s, area ?? (s === 'news' ? 'conference' : s === 'youth' ? 'youth' : ''), JSON.stringify(extra), body, author, church, date, slug, review, when, by, when, assignee, due, publishAt, publishAt ? P.admin.id : null, error, announcement,
    issue, published ? 'db' : null, published ? when : null, status === 'rejected' ? when : null, submitter ? SECRET.name : null, submitter ? SECRET.email : null, submitter ? SECRET.phone : null, submitter ? SECRET.church : null);
}
function story(slug, title, o = {}) {
  const { s = 'news', kind = null, date = '2026-02-01', featured = 0, issue = null, at = null, author = 'Synthetic Author', church = '', body = 'Made up.', area = null, extra = [], status = 'live', hidden = 0, photo = false } = o;
  stamp += 1000;
  const when = at ?? stamp;
  const announcement = kind ? JSON.stringify({ kind, eventDate: kind === 'event' ? dayOf(10) : '', location: '', links: [], videoUrl: '' }) : null;
  const id = add(`INSERT INTO stories (slug, title, dek, section, area, additional_sections, author, church, date, body, featured, draft, status, source, published_at, updated_at, announcement, newsletter_issue)
    VALUES (?, ?, 'x', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'editor', ?, ?, ?, ?)`, slug, title, s, area ?? (s === 'news' ? 'conference' : s === 'youth' ? 'youth' : ''), JSON.stringify(extra), author, church, date, body, featured, hidden, status, when, when, announcement, issue);
  if (photo) run("INSERT INTO story_photos (story_id, position, kind, url, alt) VALUES (?, 0, 'lead', '/images/stories/synthetic/made-up.jpg', 'A made-up picture')", id);
  return id;
}
/** A live story with the draft that published it. */
function published(slug, title, so = {}, d = {}) {
  story(slug, title, so);
  return draft(d.title ?? title, { status: 'published', published: true, slug, s: so.s, kind: so.kind, date: so.date, issue: so.issue, author: so.author ?? 'Synthetic Author', church: so.church, extra: so.extra, ...d });
}

const SECTIONS = ['news', 'youth', 'features', 'kids'];
function seed() {
  db = openDatabase(dataDir);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
  person('admin', { role: 'admin', access: 'full' });
  person('editor', { access: 'full' });
  person('section', { access: 'section', sections: ['youth'] });
  person('writer');
  person('other');
  SINGLES.forEach(([p, s], i) => { const id = `custom-${i}`; customRole(id, [[p, s]]); person(`only ${p} ${s}`, { roleId: id, sections: s === 'sections' ? ['youth'] : [] }); });
  customRole('custom-bare', []);
  person('bare', { roleId: 'custom-bare' });
  person('extra', { extras: [['stories.publish', 'grant', 'all', Date.now() + DAY]] });
  person('expired', { extras: [['stories.publish', 'grant', 'all', Date.now() - DAY]] });
  person('limited', { access: 'full', extras: [['stories.reject', 'remove', 'all', null]] });
  for (const [n, t] of [[5, 'Synthetic issue five'], [6, '']]) run('INSERT INTO newsletter_issues(number,date,title,created_at,updated_at) VALUES(?,?,?,?,?)', n, '2026-09-01', t, 1, 1);

  // Issue #251 review: a live News story whose open draft moved to Youth and belongs to someone who may assign only in News.
  customRole('custom-moved', [['stories.publish', 'sections'], ['stories.edit', 'own']]);
  person('moved', { roleId: 'custom-moved', sections: ['news'] });
  story('synthetic-moved', 'Synthetic moved live');
  draft('Synthetic moved headline', { by: P.moved.id, s: 'youth', slug: 'synthetic-moved', kind: 'event', review: 'draft', assignee: P.other.id, published: true, status: 'in_review' });
  // ...and one whose waiting draft that person can't open at all.
  story('synthetic-sealed', 'Synthetic sealed live');
  draft('Synthetic zebra headline', { by: P.other.id, s: 'youth', slug: 'synthetic-sealed', kind: 'event', review: 'draft', assignee: P.other.id, published: true, status: 'in_review' });
  draft('Synthetic form news waiting', { source: 'form', submitter: true, church: 'Synthetic Oak Church' });
  draft('Synthetic agent youth waiting', { source: 'agent', s: 'youth', submitter: true });
  draft('Synthetic writer story waiting', { by: P.writer.id, author: 'Synthetic Writer' });
  draft('Synthetic writer unfinished', { by: P.writer.id, review: 'draft', due: dayOf(-3), assignee: P.writer.id });
  draft('Synthetic writer changes asked', { by: P.writer.id, review: 'changes', s: 'features' });
  draft('Synthetic writer event', { by: P.writer.id, review: 'draft', kind: 'event', issue: 5 });
  draft('Synthetic editor unfinished', { by: P.editor.id, review: 'draft', due: dayOf(5), assignee: P.editor.id, date: '2025-11-05' });
  draft('Synthetic youth assigned', { s: 'youth', by: P.other.id, review: 'draft', assignee: P.writer.id });
  draft('Synthetic hidden news', { by: P.other.id, review: 'draft', body: 'quokka hidden words' });
  draft('Synthetic scheduled soon', { publishAt: Date.now() + 2 * DAY, issue: 6 });
  draft('Synthetic scheduled later youth', { publishAt: Date.now() + 9 * DAY, s: 'youth', kind: 'announcement' });
  draft('Synthetic schedule failed', { publishAt: Date.now() - 3600000, error: 'save_failed' });
  draft('Synthetic draft announcement', { kind: 'announcement', review: 'draft', extra: ['youth'] });
  draft('Synthetic rejected news', { status: 'rejected', source: 'form', submitter: true });
  draft('Synthetic rejected writer kids', { status: 'rejected', by: P.writer.id, s: 'kids' });
  draft('Synthetic orphan published', { status: 'published', published: true, slug: 'synthetic-gone' });
  published('synthetic-adopted-like', 'Synthetic published by editor', { featured: 1, issue: 5, photo: true });
  story('synthetic-adopted', 'Synthetic adopted story', { date: '2024-05-05', s: 'features', photo: true });
  story('synthetic-adopted-youth', 'Synthetic adopted youth', { s: 'youth', featured: 1 });
  story('synthetic-live-event', 'Synthetic live event', { kind: 'event', extra: ['youth'] });
  story('synthetic-live-kids', 'Synthetic live kids', { s: 'kids', kind: 'announcement', church: 'Synthetic Oak Church' });
  story('synthetic-hidden-live', 'Synthetic unpublished story', { status: 'unpublished' });
  published('synthetic-changes', 'Synthetic changes waiting', {}, { status: 'new', review: 'submitted', title: 'Synthetic changes waiting, new headline', due: dayOf(-1), assignee: P.writer.id });
  published('synthetic-changes-youth', 'Synthetic youth changes waiting', { s: 'youth', photo: true }, { status: 'in_review', review: 'draft' });
  published('synthetic-changes-scheduled', 'Synthetic live with a scheduled edit', {}, { status: 'new', publishAt: Date.now() + 3 * DAY });
  published('synthetic-edit-rejected', 'Synthetic live with a rejected edit', { s: 'features' }, { status: 'rejected' });
  published('synthetic-retyped', 'Synthetic story becoming an event', {}, { status: 'new', review: 'draft', kind: 'event' });
  for (let i = 0; i < 12; i++) story(`synthetic-old-${i}`, `Synthetic archive ${String.fromCharCode(65 + i)}`, { s: SECTIONS[i % 4], date: `20${20 + (i % 5)}-0${1 + (i % 9)}-10`, at: 5000, author: i % 2 ? 'Synthetic Author' : 'Synthetic Other' });
  for (let i = 0; i < 20; i++) draft(`Synthetic pile ${String.fromCharCode(65 + (i % 6))}`, { s: SECTIONS[i % 4], review: i % 3 ? 'draft' : 'submitted', by: i % 4 === 0 ? P.writer.id : P.other.id, at: 4000, source: i % 5 === 0 ? 'agent' : 'editor' });
}

// ---------- reading pages ----------
/** The rows of a Content page: what they are, and what they say. */
function rowsOf(html) {
  return [...mainOf(html).matchAll(/<li class="ct-row"([^>]*)>([\s\S]*?)<\/li>/g)].map((m) => ({
    slug: attr(m[1], 'data-slug'), draft: attr(m[1], 'data-draft') === null ? null : Number(attr(m[1], 'data-draft')), kind: attr(m[1], 'data-kind'),
    title: unescape(/<a class="ct-title"[^>]*>([\s\S]*?)<\/a>/.exec(m[2])?.[1] ?? ''), state: unescape(/data-state[^>]*>([^<]*)</.exec(m[2])?.[1] ?? ''), body: m[2],
  }));
}
const countOf = (html, attribute, key) => Number(new RegExp(`data-${attribute}="${key}"[^>]*>[^<]*<span class="ct-n"[^>]*>(\\d+)<`).exec(html)?.[1] ?? NaN);
const tabsOf = (html, attribute) => [...html.matchAll(new RegExp(`data-${attribute}="(\\w+)"`, 'g'))].map((m) => m[1]);
const totalOf = (html) => Number(/id="ct-count"[^>]*><strong[^>]*>(\d+)</.exec(html)?.[1] ?? NaN);
const workKey = (r) => (r.slug ? `s:${r.slug}` : `d:${r.draft}`);
/** Every row of a view, page by page. */
async function crawl(who, query) {
  const rows = [];
  let first;
  for (let page = 1; page < 40; page++) {
    const r = await get(who, `/admin/content?${query}&perPage=25&page=${page}`);
    if (r.status !== 200) throw new Error(`${who} ${query}: ${r.status}`);
    first ??= r.text;
    rows.push(...rowsOf(r.text));
    if (!r.text.includes('rel="next"')) break;
  }
  return { rows, html: first };
}
const sorted = (a) => [...a].sort();
const same = (a, b) => sorted(a).join() === sorted(b).join();

/** What the current lists show a person: draft ids of the drafts list, slugs of the Published list. */
const OLD = new Map();
async function oldLists(who) {
  if (OLD.has(who)) return OLD.get(who);
  const collect = async (url, re) => {
    const out = new Set();
    for (let page = 1; page < 20; page++) {
      const r = await get(who, `${url}${url.includes('?') ? '&' : '?'}perPage=100&page=${page}`);
      if (r.status !== 200) return { out, open: false };
      for (const m of mainOf(r.text).matchAll(re)) out.add(m[1]);
      if (!r.text.includes('rel="next"')) break;
    }
    return { out, open: true };
  };
  // Table rows only: the "Newest published" panel and the live section are other things.
  const draftRows = /<a class="adm-title"[^>]*href="\/admin\/drafts\/(\d+)"/g;
  const drafts = await collect('/admin?status=all&kind=all', draftRows);
  const live = await collect('/admin/published', /<a class="adm-title"[^>]*href="[^"]*\/stories\/([a-z0-9-]+)\/"/g);
  const value = { drafts: drafts.out, live: live.out, liveOpen: live.open };
  OLD.set(who, value);
  return value;
}

// ---------- the same works as the current lists ----------
async function agreement() {
  const snap = snapshot();
  for (const who of Object.keys(P)) {
    const old = await oldLists(who);
    const all = await crawl(who, 'status=all');
    const rejected = await crawl(who, 'status=rejected');
    const rows = [...all.rows, ...rejected.rows.filter((r) => !all.rows.some((a) => workKey(a) === workKey(r)))];
    const draftIds = rows.flatMap((r) => (r.draft === null ? [] : [String(r.draft)]));
    const slugs = rows.flatMap((r) => (r.slug === null ? [] : [r.slug]));
    check(`${who}: the drafts are those the drafts list shows`, same(draftIds, old.drafts), `${sorted(draftIds)} / ${sorted(old.drafts)}`);
    check(`${who}: the live stories are those the Published list shows`, same(slugs, old.live), `${sorted(slugs)} / ${sorted(old.live)}`);
    for (const t of tabsOf(all.html, 'status')) {
      const view = await crawl(who, `status=${t}`);
      const keys = view.rows.map(workKey);
      check(`${who}: ${t}: no work twice, no draft twice`, new Set(keys).size === keys.length && new Set(view.rows.flatMap((r) => r.draft ?? [])).size === view.rows.filter((r) => r.draft !== null).length, keys.join());
      check(`${who}: ${t}: the tab says how many rows there are`, countOf(all.html, 'status', t) === keys.length && totalOf(view.html) === keys.length, `${countOf(all.html, 'status', t)} ${totalOf(view.html)} ${keys.length}`);
    }
    for (const t of ['story', 'announcement', 'event']) {
      const view = await crawl(who, `type=${t}`);
      check(`${who}: type ${t}: the tab says how many rows there are`, countOf(all.html, 'type', t) === view.rows.length && countOf(view.html, 'status', 'all') === view.rows.length, `${countOf(all.html, 'type', t)} ${view.rows.length}`);
      check(`${who}: type ${t}: its status tabs count its rows`, countOf(view.html, 'status', 'drafts') === (await crawl(who, `type=${t}&status=drafts`)).rows.length);
    }
    for (const [type, url] of [['announcement', '/admin/announcements'], ['event', '/admin/events']]) {
      const r = await get(who, `${url}?status=all&perPage=100`);
      const ids = [...mainOf(r.text).matchAll(/<a class="adm-title"[^>]*href="\/admin\/drafts\/(\d+)"/g)].map((m) => m[1]);
      const view = [...(await crawl(who, `type=${type}`)).rows, ...(await crawl(who, `type=${type}&status=rejected`)).rows];
      const have = new Set(view.flatMap((x) => (x.draft === null ? [] : [String(x.draft)])));
      const live = old.liveOpen ? [...mainOf((await get(who, `/admin/published?kind=${type}&perPage=100`)).text).matchAll(/<a class="adm-title"[^>]*href="[^"]*\/stories\/([a-z0-9-]+)\/"/g)].map((m) => m[1]) : [];
      check(`${who}: ${url} shows nothing Content doesn't`, ids.every((i) => have.has(i)) && live.every((s) => view.some((x) => x.slug === s)), `${ids} ${[...have]} ${live}`);
    }
    check(`${who}: Published tab only for those who have the Published list`, tabsOf(all.html, 'status').includes('published') === old.liveOpen);
    // Nothing of a submitter's contact details, ever; the church they typed only in search, never on the page.
    const text = all.html + rejected.html;
    check(`${who}: no submitter details`, ![SECRET.name, SECRET.email, SECRET.phone, SECRET.church].some((s) => text.includes(s)));
    for (const needle of [SECRET.email, SECRET.name, SECRET.phone]) check(`${who}: contact details are not searchable (${needle.slice(0, 6)})`, rowsOf((await get(who, `/admin/content?q=${encodeURIComponent(needle)}`)).text).length === 0);
    const byChurch = rowsOf((await get(who, `/admin/content?q=${encodeURIComponent(SECRET.church)}`)).text).map((r) => String(r.draft));
    const before = [...mainOf((await get(who, `/admin?status=all&kind=all&perPage=100&q=${encodeURIComponent(SECRET.church)}`)).text).matchAll(/<a class="adm-title"[^>]*href="\/admin\/drafts\/(\d+)"/g)].map((m) => m[1]);
    check(`${who}: the submitter's church is searched as the drafts list searches it`, byChurch.every((i) => before.includes(i)) && (before.length === 0) === (byChurch.length === 0), `${byChurch} / ${before}`);
  }
  const movedRow = async (who) => rowsOf((await get(who, '/admin/content?q=moved')).text).find((r) => r.slug === 'synthetic-moved');
  const theirs = await movedRow('moved'), full = await movedRow('admin');
  check('an assignee is named by the draft’s section, not the live story’s', !!theirs && theirs.body.includes('Assigned to someone else') && !theirs.body.includes('Synthetic other'), theirs?.body);
  check('...and to someone who may assign there', !!full && /(Assigned to|was) Synthetic other/.test(full.body), full?.body);
  check('a waiting headline and type are said beside the live ones', !!full && full.title === 'Synthetic moved live' && /data-waiting[^>]*>Waiting draft: Synthetic moved headline \(Event\)</.test(full.body), full?.body);
  const sealed = rowsOf((await get('moved', '/admin/content?q=sealed')).text).find((r) => r.slug === 'synthetic-sealed');
  check('...and never to someone who can’t open that draft: only that changes wait', !!sealed && sealed.draft === null && sealed.state.includes('changes waiting') && !/data-waiting|zebra|Synthetic other|[Aa]ssigned/.test(sealed.body), sealed?.body);
  const zebra = async (who, query) => (await get(who, `/admin/content?${query}`)).text;
  check('...its headline finds nothing and its type lists nothing for them', !rowsOf(await zebra('moved', 'q=zebra')).length && !(await crawl('moved', 'type=event')).rows.some((r) => r.slug === 'synthetic-sealed'));
  check('...while an administrator finds it', rowsOf(await zebra('admin', 'q=zebra')).length === 1);
  check('a Contributor never sees another’s draft', !(await crawl('writer', 'q=quokka')).rows.length && (await crawl('admin', 'q=quokka')).rows.length === 1);
  check('looking writes nothing', snapshot() === snap);
  check('signed out goes to sign-in', (await get(null, '/admin/content')).status === 302);
}

// ---------- filters and sorts against a plain model ----------
function model(old) {
  const drafts = q('SELECT * FROM drafts');
  const stories = q("SELECT * FROM stories WHERE status = 'live' AND draft = 0").filter((s) => old.live.has(s.slug));
  const works = stories.map((s) => { const d = drafts.find((x) => x.slug === s.slug); return { s, d: d ?? null, seen: !!d && old.drafts.has(String(d.id)) }; });
  for (const d of drafts) if (old.drafts.has(String(d.id)) && !stories.some((s) => s.slug === d.slug)) works.push({ s: null, d, seen: true });
  return works;
}
const kindOf = (x) => { try { const k = JSON.parse(x.announcement ?? 'null')?.kind; return k === 'event' || k === 'announcement' ? k : 'story'; } catch { return 'story'; } };
const isOpen = (w) => w.seen && ['new', 'in_review'].includes(w.d.status);
const reviewOf = (d) => (d.review_state === 'draft' || d.review_state === 'changes' ? d.review_state : d.review_state === 'approved' && d.review_version === d.updated_at ? 'approved' : 'submitted');
const hasSection = (x, key) => x.section === key || JSON.parse(x.additional_sections || '[]').includes(key);
function matches(w, f, who) {
  const text = (x, fields) => fields.some((k) => (x[k] ?? '').toLowerCase().includes(f.q.toLowerCase()));
  const common = (x) => (!f.section || (f.area ? x.section === f.section && x.area === f.area : hasSection(x, f.section))) && (!f.issue || (f.issue === 'none' ? x.newsletter_issue === null : x.newsletter_issue === Number(f.issue))) && (!f.year || x.date.startsWith(f.year));
  const storySide = w.s && !f.source && !f.assigned && !f.overdue && common(w.s) && (!f.featured || w.s.featured === 1) && (!f.q || text(w.s, ['title', 'slug', 'church', 'author', 'body']));
  const d = w.d;
  const draftSide = w.seen && !f.featured && common(d) && (!f.q || text(d, ['title', 'church', 'author', 'body'])) && (!f.source || d.source === f.source)
    && (!f.assigned || (f.assigned === 'nobody' ? d.assignee_id === null : d.assignee_id === P[who].id))
    && (!f.overdue || (['new', 'in_review'].includes(d.status) && !!d.due_date && d.due_date < today));
  return !!(storySide || draftSide);
}
const isType = (w, t) => t === 'all' || (w.s ? kindOf(w.s) === t || (isOpen(w) && kindOf(w.d) === t) : kindOf(w.d) === t);
function inStatus(w, st) {
  if (st === 'all') return !!w.s || w.d.status !== 'rejected';
  if (st === 'published') return !!w.s || w.d.status === 'published';
  if (st === 'rejected') return w.seen && w.d.status === 'rejected';
  if (!isOpen(w)) return false;
  if (st === 'scheduled') return w.d.publish_at !== null;
  return w.d.publish_at === null && (st === 'review' ? reviewOf(w.d) === 'submitted' : reviewOf(w.d) !== 'submitted');
}
/** The key each order goes by, and whether it goes upward. */
const SORTS = {
  changed: [(w) => (!w.s || isOpen(w) ? w.d.updated_at : (w.d?.published_at && w.d.unpublished_at == null && w.d.published_commit ? w.d.published_at : w.s.published_at ?? w.s.updated_at)), false],
  title: [(w) => (w.s ? w.s.title : w.d.title).toLowerCase(), true],
  date: [(w) => (w.s ? w.s.date : w.d.date), false],
  scheduled: [(w) => (!w.s || isOpen(w) ? w.d.publish_at : null), true],
  due: [(w) => (!w.s || isOpen(w) ? w.d.due_date : null), true],
  published: [(w) => (w.s ? (w.d?.published_commit && w.d.unpublished_at == null ? w.d.published_at : null) ?? w.s.published_at : w.d.published_at), false],
  oldest: [(w) => (!w.s || w.seen ? w.d.created_at : w.s.published_at), true],
};
const keyOfWork = (w) => (w.s ? `s:${w.s.slug}` : `d:${w.d.id}`);
let random = 42;
const pick = (list) => { random = (random * 1103515245 + 12345) % 2147483648; return list[Math.floor((random / 2147483648) * list.length)]; };
async function filters() {
  const VALUES = {
    type: ['all', 'story', 'announcement', 'event'], status: ['all', 'review', 'drafts', 'scheduled', 'published', 'rejected'],
    q: ['', 'synthetic', 'oak', 'writer', 'quokka', 'synthetic-old', 'no-such-thing'], section: ['', ...SECTIONS], area: ['', 'conference'], issue: ['', 'none', '5', '6'], year: ['', '2026', '2025', '2021'],
    source: ['', 'form', 'agent', 'editor'], featured: ['', 'yes'], assigned: ['', 'me', 'nobody'], overdue: ['', 'yes'], sort: ['', ...Object.keys(SORTS)],
  };
  for (const who of ['admin', 'section', 'writer']) {
    const old = await oldLists(who);
    const works = model(old);
    const cases = [];
    for (const [k, list] of Object.entries(VALUES)) for (const v of list.slice(1)) cases.push({ [k]: v });
    for (let i = 0; i < (who === 'admin' ? 250 : 100); i++) {
      const c = {};
      const n = pick([2, 2, 3, 4]);
      for (let j = 0; j < n; j++) { const k = pick(Object.keys(VALUES)); c[k] = pick(VALUES[k]); }
      cases.push(c);
    }
    let bad = 0;
    for (const c of cases) {
      const f = { type: 'all', status: 'all', ...c };
      if (f.status === '') f.status = 'all';
      if (!old.liveOpen) { if (f.status === 'published') f.status = 'all'; f.featured = ''; f.issue = ''; }
      if (f.area && f.section !== 'news') f.area = '';
      const sort = f.sort || (f.status === 'published' ? 'published' : f.status === 'scheduled' ? 'scheduled' : 'changed');
      const expected = works.filter((w) => matches(w, f, who) && isType(w, f.type) && inStatus(w, f.status));
      const got = (await crawl(who, new URLSearchParams(c).toString())).rows.map(workKey);
      const [key, up] = SORTS[sort];
      const keys = got.map((g) => { const w = expected.find((x) => keyOfWork(x) === g); return w ? key(w) ?? null : undefined; });
      const inOrder = keys.every((k, i) => !i || k === null || (keys[i - 1] !== null && (up ? keys[i - 1] <= k : keys[i - 1] >= k)));
      const right = same(got, expected.map(keyOfWork)) && inOrder;
      if (!right) bad++;
      if (!right && bad <= 4) check(`${who}: ${JSON.stringify(c)}`, false, `got ${got} want ${expected.map(keyOfWork)} order ${keys}`);
    }
    check(`${who}: ${cases.length} views match the model`, bad === 0, `${bad} differ`);
  }
  // Ties are broken the same way every time: walking the pages gives each once.
  const a = (await crawl('admin', 'sort=changed')).rows.map(workKey), b = (await crawl('admin', 'sort=changed')).rows.map(workKey);
  check('paging is stable with equal dates', a.join() === b.join() && new Set(a).size === a.length && a.length > 50, `${a.length}`);
}

// ---------- addresses ----------
async function hostile() {
  const plain = rowsOf((await get('admin', '/admin/content')).text).map(workKey).join();
  const BAD = ["type=x' OR 1=1--", 'status=all);DROP TABLE drafts', 'section=nope', 'sort=title;--', 'perPage=1000000', 'page=-1', 'page=1e9', 'issue=-5', 'year=abcd', 'source=system', 'assigned=../..', 'overdue=maybe', 'work=all', 'featured=1', 'type[]=event', 'status=published%00', 'sort=__proto__', 'type=constructor', 'status=toString', 'back=//evil.invalid'];
  for (const b of BAD) {
    const r = await get('admin', `/admin/content?${encodeURI(b)}`);
    check(`hostile ${b} is the plain list`, r.status === 200 && rowsOf(r.text).map(workKey).join() === plain, `${r.status}`);
  }
  const x = await get('admin', `/admin/content?q=${encodeURIComponent('"><script>alert(1)</script>')}`);
  check('a typed search is escaped', x.status === 200 && !x.text.includes('"><script>'), x.text.slice(Math.max(0, x.text.indexOf('alert(1)') - 200), x.text.indexOf('alert(1)') + 60));
  check('a very long search is cut, not an error', (await get('admin', `/admin/content?q=${'a'.repeat(5000)}`)).status === 200);
  check('a page past the end is the last one', rowsOf((await get('admin', '/admin/content?page=999999')).text).length > 0);
  check('percent and underscore are only letters', rowsOf((await get('admin', '/admin/content?q=%25')).text).length === 0 && rowsOf((await get('admin', '/admin/content?q=_%25_')).text).length === 0);
}

// ---------- the way back ----------
async function wayBack() {
  const view = '/admin/content?status=drafts&section=news&sort=title';
  const page = await get('admin', view);
  const rows = rowsOf(page.text);
  const id = rows.find((r) => r.draft !== null).draft;
  const link = `/admin/drafts/${id}?back=${encodeURIComponent(view)}`;
  check('a row’s link carries the view', hrefs(page.text).includes(link), hrefs(mainOf(page.text)).filter((h) => h.includes('drafts/')).slice(0, 2).join());
  check('the editor leads back to it', (await get('admin', link)).text.includes(`href="${view.replaceAll('&', '&#38;')}"`) || hrefs((await get('admin', link)).text).includes(view));
  for (const bad of ['//evil.invalid', 'https://evil.invalid/admin/content', '/admin/content/../editors', '/admin/content%2F..', '/admin/editors', '?q=1']) {
    const r = await get('admin', `/admin/drafts/${id}?back=${encodeURIComponent(bad)}`);
    check(`editor ignores back=${bad}`, r.status === 200 && !r.text.includes('evil.invalid') && /class="studio-back ed-back"[^>]*data-kind-back|data-kind-back[^>]*class="studio-back/.test(r.text), `${r.status}`);
  }
  setNew('admin', true);
  check('switched to the new dashboard, the editor leads to Content without any back', hrefs((await get('admin', `/admin/drafts/${id}`)).text).includes('/admin/content'));
  const nav = (await get('admin', '/admin/content')).text;
  check('new menu: Content is current', /href="\/admin\/content"[^>]*aria-current="page"/.test(nav));
  setNew('admin', false);
  const jar = {};
  await get(null, '/admin/content?status=scheduled&type=event&evil=1', { jar });
  check('a signed-out visit is remembered, rebuilt', (await get('admin', '/admin/login', { jar })).loc === '/admin/content?type=event&status=scheduled');
  // Edit on a live row: into the editor and back.
  const liveView = '/admin/content?status=published';
  const r = await req('admin', 'POST', '/api/admin/stories/edit', { slug: 'synthetic-live-kids', back: liveView });
  check('Edit on a live story goes to the editor, remembering the view', r.status === 303 && /^\/admin\/drafts\/\d+\?back=/.test(r.loc) && decodeURIComponent(r.loc.split('back=')[1]) === liveView, `${r.status} ${r.loc}`);
  run("DELETE FROM drafts WHERE slug = 'synthetic-live-kids'");
  const gone = await req('admin', 'POST', '/api/admin/stories/edit', { slug: 'no-such-story', back: liveView });
  check('an error returns to the view', gone.loc.startsWith('/admin/content?status=published&e='), gone.loc);
  const hostileBack = await req('admin', 'POST', '/api/admin/stories/edit', { slug: 'no-such-story', back: '//evil.invalid' });
  check('a hostile back never leaves the dashboard', hostileBack.loc.startsWith('/admin/published?'), hostileBack.loc);
}

// ---------- ticking and the confirmation pages ----------
const hidden = (html, name) => [...html.matchAll(new RegExp(`<input type="hidden" name="${name}" value="([^"]*)"`, 'g'))].map((m) => unescape(m[1]));
async function bulk() {
  const view = '/admin/content?type=all';
  const rows = (await crawl('admin', 'status=all')).rows;
  const pickOf = (r) => /name="pick"[^>]*value="([^"]*)"/.exec(r.body)?.[1] ?? /value="([^"]*)"[^>]*name="pick"/.exec(r.body)?.[1];
  const find = (title) => { const r = rows.find((x) => x.title === title); return { r, pick: pickOf(r) }; };
  const draftOnly = find('Synthetic writer story waiting'), liveOnly = find('Synthetic adopted story'), both = find('Synthetic changes waiting');
  check('each kind of row carries what it is', /^\d+\.\d+:$/.test(draftOnly.pick) && liveOnly.pick === ':synthetic-adopted' && /^\d+\.\d+:synthetic-changes$/.test(both.pick), `${draftOnly.pick} ${liveOnly.pick} ${both.pick}`);
  const post = (who, action, picks, extra = {}) => req(who, 'POST', '/admin/bulk', [['action', action], ['back', view], ...picks.map((p) => ['pick', p]), ...Object.entries(extra)]);
  const snap = snapshot();
  const mix = [draftOnly.pick, liveOnly.pick, both.pick];
  let r = await post('admin', 'publish', mix);
  check('publish of a mix asks first, about the drafts only', r.status === 200 && hidden(r.text, 'id').length === 2 && hidden(r.text, 'slug').length === 0 && hidden(r.text, 'step').includes('run'), `${r.status} ${hidden(r.text, 'id')}`);
  check('...and says what it left out', /id="bulk-left-out"[\s\S]*?Synthetic adopted story[\s\S]*?<\/div>/.test(r.text) && r.text.includes('no open draft'));
  r = await post('admin', 'unpublish', mix);
  check('unpublish of a mix asks first, about the live stories only', r.status === 200 && same(hidden(r.text, 'slug'), ['synthetic-adopted', 'synthetic-changes']) && hidden(r.text, 'id').length === 0, `${hidden(r.text, 'slug')}`);
  check('...and says what it left out', /id="bulk-left-out"[\s\S]*?Synthetic writer story waiting/.test(r.text) && r.text.includes('not published'));
  r = await post('admin', 'edit', mix);
  check('Edit fields carries what was left out to the confirmation', hidden(r.text, 'left').join() === 's' + 'synthetic-adopted', hidden(r.text, 'left').join());
  const confirmPage = await req('admin', 'POST', '/admin/bulk', [['action', 'edit'], ['back', view], ['step', 'confirm'], ['left', 'ssynthetic-adopted'], ...hidden(r.text, 'id').map((i) => ['id', i]), ...hidden(r.text, 'id').map((i) => [`v_${i}`, hidden(r.text, `v_${i}`)[0]]), ['tick_section', '1'], ['e_section', 'news|conference']]);
  check('...which still says it', confirmPage.status === 200 && confirmPage.text.includes('id="bulk-left-out"') && confirmPage.text.includes('Synthetic adopted story'), `${confirmPage.status} ${/class="admin-error"[\s\S]{0,300}/.exec(confirmPage.text)?.[0]}`);
  r = await post('admin', 'publish', [liveOnly.pick]);
  check('nothing that fits is a plain refusal', r.status === 400 && r.text.includes('Nothing you ticked has an open draft'), `${r.status}`);
  r = await post('admin', 'publish', ['1.2:../../x', 'junk', '9;DROP']);
  check('junk picks select nothing', r.status === 400, `${r.status}`);
  check('nothing was changed by any of that', snapshot() === snap);
  const hiddenDraft = one("SELECT id, updated_at FROM drafts WHERE title = 'Synthetic hidden news'");
  const theirs = await post('writer', 'publish', [`${hiddenDraft.id}.${hiddenDraft.updated_at}:`]);
  check('a Contributor can’t use bulk at all', [403, 404].includes(theirs.status) && !theirs.text.includes('Synthetic hidden news'), `${theirs.status}`);
  const sec = await post('section', 'publish', [`${hiddenDraft.id}.${hiddenDraft.updated_at}:`, ':synthetic-old-0']);
  check('a section editor posting a hidden draft learns nothing about it', !sec.text.includes('Synthetic hidden news') && !sec.text.includes('Synthetic archive A'), `${sec.status}`);
  // The confirmation runs as it always did, and leads back to the view.
  r = await post('admin', 'reject', [draftOnly.pick]);
  const id = hidden(r.text, 'id')[0];
  r = await req('admin', 'POST', '/admin/bulk', [['action', 'reject'], ['back', view], ['step', 'run'], ['id', id], [`v_${id}`, hidden(r.text, `v_${id}`)[0]]]);
  check('confirmed, it runs and leads back to the Content view', r.status === 200 && one('SELECT status FROM drafts WHERE id = ?', Number(id)).status === 'rejected' && hrefs(r.text).includes('/admin/content'), `${r.status}`);
  run("UPDATE drafts SET status = 'new', rejected_at = NULL WHERE id = ?", Number(id));
  // A stale version from the list is refused, as from the drafts list.
  r = await post('admin', 'reject', [`${id}.1:`]);
  r = await req('admin', 'POST', '/admin/bulk', [['action', 'reject'], ['back', view], ['step', 'run'], ['id', id], [`v_${id}`, '1']]);
  check('a stale version changes nothing', one('SELECT status FROM drafts WHERE id = ?', Number(id)).status === 'new', `${r.status}`);
  const contributor = await get('writer', '/admin/content');
  check('a Contributor has no tick boxes', !contributor.text.includes('name="pick"') && !contributor.text.includes('id="bulk-form"'));
}

// ---------- thumbnails and Home's links ----------
async function thumbnails() {
  const hiddenDraft = one("SELECT id FROM drafts WHERE title = 'Synthetic hidden news'").id;
  const flyer = one("SELECT id FROM drafts WHERE title = 'Synthetic draft announcement'").id;
  const own = one("SELECT id FROM drafts WHERE title = 'Synthetic writer unfinished'").id;
  const photo = (id) => add("INSERT INTO draft_photos (draft_id, position, path, ext, alt, created_at) VALUES (?, 0, ?, 'jpg', 'Made up', 1)", id, `${id}/made-up.jpg`);
  const [hp, fp, op] = [photo(hiddenDraft), photo(flyer), photo(own)];
  const admin = (await crawl('admin', 'status=all')).rows;
  const imgs = admin.flatMap((r) => (r.body.match(/<img[^>]*>/g) ?? []));
  check('thumbnails are lazy, sized and from the site', imgs.length >= 4 && imgs.every((i) => /loading="lazy"/.test(i) && /width="72"/.test(i) && /height="54"/.test(i) && /src="\/(api\/admin\/photos\/\d+|media\/|images\/stories\/)/.test(i)), imgs.slice(0, 3).join());
  const flyerRow = admin.find((r) => r.draft === flyer);
  check('a flyer is shown whole', flyerRow.body.includes('ct-flyer') && flyerRow.body.includes(`/api/admin/photos/${fp}`) && !/<img[^>]*object-position/.test(flyerRow.body));
  const writer = (await get('writer', '/admin/content')).text;
  check('a Contributor gets their own thumbnail and no other', writer.includes(`/api/admin/photos/${op}"`) && !writer.includes(`/api/admin/photos/${hp}"`));
  run('DELETE FROM draft_photos WHERE id IN (?, ?, ?)', hp, fp, op);
  setNew('writer', true);
  const home = (await get('writer', '/admin/home')).text;
  for (const link of uniq(hrefs(mainOf(home)).filter((h) => h.startsWith('/admin/content')))) {
    const r = await get('writer', link);
    check(`Home's link ${link} opens its view`, r.status === 200 && (!link.includes('work=') || r.text.includes('My work:')), `${r.status}`);
    if (link.includes('work=')) {
      const group = link.split('work=')[1];
      const old = draftLinks((await get('writer', `/admin?kind=all&status=all&perPage=100&work=${group}`)).text);
      check(`...which is what the drafts list shows for ${group}`, same((await crawl('writer', `work=${group}`)).rows.map((x) => String(x.draft)), old), `${old}`);
    }
  }
  setNew('writer', false);
}
const uniq = (a) => [...new Set(a)];
const draftLinks = (html) => [...mainOf(html).matchAll(/<a class="adm-title"[^>]*href="\/admin\/drafts\/(\d+)"/g)].map((m) => m[1]);

// ---------- the see-as view ----------
async function seeAs() {
  const jar = {};
  const viewed = await req('admin', 'POST', '/admin/roles', { action: 'view', role: 'contributor', page_user: String(P.admin.id) }, { jar });
  check('see-as starts', viewed.status === 303);
  const snap = snapshot();
  const v = await get('admin', '/admin/content', { jar });
  check('see-as Content is open and marked', v.status === 200 && v.text.includes('Read only'), `${v.status}`);
  const forms = [...mainOf(v.text).matchAll(/<form[^>]*method="post"[^>]*>/g)].map((m) => m[0]);
  check('...no form in it goes anywhere', forms.every((f) => f.includes('action="/admin/view-as/closed"')), forms.join());
  check('...shows no more than that role would', !v.text.includes('Synthetic hidden news'));
  check('...and writes nothing', (await req('admin', 'POST', '/api/admin/stories/edit', { slug: 'synthetic-adopted' }, { jar })).status === 403 && snapshot() === snap);
}

// ---------- 2,000 items ----------
async function big() {
  db.exec('BEGIN');
  for (let i = 0; i < 1000; i++) story(`synthetic-bulk-${i}`, `Synthetic bulk story ${i}`, { s: SECTIONS[i % 4], photo: i % 2 === 0, at: 6000 + (i % 7) });
  for (let i = 0; i < 1000; i++) {
    const id = draft(`Synthetic bulk draft ${i}`, { s: SECTIONS[i % 4], review: i % 2 ? 'draft' : 'submitted', by: i % 10 === 0 ? P.writer.id : P.other.id, slug: i % 4 === 0 ? `synthetic-bulk-${i}` : null, body: 'word '.repeat(600) });
    if (i % 3 === 0) run("INSERT INTO draft_photos (draft_id, position, path, ext, alt, created_at) VALUES (?, 0, 'x/y.jpg', 'jpg', 'Made up', 1)", id);
  }
  db.exec('COMMIT');
  for (const [who, url] of [['admin', '/admin/content'], ['admin', '/admin/content?q=bulk&sort=title&page=40'], ['admin', '/admin/content?status=drafts&section=youth'], ['section', '/admin/content'], ['writer', '/admin/content']]) {
    await get(who, url);
    const times = [];
    for (let i = 0; i < 5; i++) { const t = performance.now(); const r = await get(who, url); times.push(performance.now() - t); if (r.status !== 200) check(`${url} opens`, false, String(r.status)); }
    const median = sorted(times.map((t) => Math.round(t))).sort((a, b) => a - b)[2];
    console.log(`      2,000 items: ${who} ${url} ${median} ms (the whole page)`);
    check(`2,000 items: ${who} ${url} opens quickly`, median < 600, `${median} ms`);
  }
  check('and counts them all', totalOf((await get('admin', '/admin/content')).text) >= 1700);
  run("DELETE FROM drafts WHERE title LIKE 'Synthetic bulk %'");
  run("DELETE FROM stories WHERE slug LIKE 'synthetic-bulk-%'");
}

// ---------- in a browser ----------
async function browser() {
  let chromium;
  try { ({ chromium } = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'))('playwright')); } catch { console.log('SKIP  browser checks (no Playwright)'); return; }
  const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  const shots = process.env.SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  for (const k of ['admin', 'writer']) setNew(k, true);
  const problems = [];
  const open = async (who, width, opts = {}) => {
    const ctx = await b.newContext({ viewport: { width, height: width < 768 ? 780 : 900 }, ...opts });
    await ctx.addCookies([{ name: '__Host-imc_session', value: P[who].token, domain: 'localhost', path: '/', secure: true }]);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => problems.push(e.message));
    return page;
  };
  for (const newFrame of [true, false]) {
    setNew('admin', newFrame);
    for (const width of [360, 390, 768, 1024, 1280]) {
      const page = await open('admin', width);
      await page.goto(`${BASE}/admin/content?status=all&section=news`);
      const m = await page.evaluate(() => {
        const target = (e) => (e.matches('input[type=checkbox]') ? e.closest('label') ?? e : e).getBoundingClientRect();
  // A mouse on a wide window gets the smaller scale of issue #349 (32px); touch, phones and narrow windows keep 44px.
        const small = [...document.querySelectorAll('.ct a, .ct button, .ct input:not([type=hidden]), .ct select, .ct summary')].filter((e) => e.checkVisibility()).filter((e) => { const r = target(e); const min = (document.body.classList.contains('nd') && matchMedia('(min-width: 1024px) and (pointer: fine)').matches ? 31.5 : 43.5); return r.height < min || r.width < min; }).map((e) => `${e.tagName}.${e.className} ${e.textContent.slice(0, 20)}`);
        return { over: document.documentElement.scrollWidth - innerWidth, small };
      });
      const frame = newFrame ? 'new' : 'current';
      check(`${frame} frame ${width}px: no sideways scrolling`, m.over <= 0, String(m.over));
      check(`${frame} frame ${width}px: targets are large enough`, m.small.length === 0, m.small.slice(0, 5).join('; '));
      await page.context().close();
    }
  }
  setNew('admin', true);
  let page = await open('admin', 390);
  await page.goto(`${BASE}/admin/content`);
  const summary = page.locator('.ct-search summary');
  await summary.focus();
  await page.keyboard.press('Enter');
  check('keyboard: Filters opens', await page.locator('.ct-filters select[name=section]').isVisible());
  const box = page.locator('.ct-row input.bulk-item[data-draft]:not([data-live])').first();
  await box.focus();
  await page.keyboard.press('Space');
  check('keyboard: a row ticks, the count follows, live-only actions go away', await box.isChecked() && (await page.locator('#bulk-count').innerText()).startsWith('1 selected') && await page.locator('button[value=unpublish]').isHidden() && await page.locator('button[value=publish]').isVisible());
  await page.locator('.ct-row input.bulk-item[data-live]:not([data-draft])').first().check();
  check('a mix says how many each action fits', await page.locator('button[value=publish]').innerText() === 'Publish drafts (1 of 2)' && await page.locator('button[value=unpublish]').innerText() === 'Unpublish (1 of 2)', await page.locator('button[value=publish]').innerText());
  await page.locator('.ct-tabs a[data-status=drafts]').focus();
  await Promise.all([page.waitForURL(/status=drafts/), page.keyboard.press('Enter')]);
  check('keyboard: a tab is a link and marks itself', await page.locator('.ct-tabs a[data-status=drafts][aria-current=page]').count() === 1);
  await page.context().close();

  // A published row's "More" (here its campaign link): no sideways scroll when open, and it closes on Escape and when focus moves on.
  run("INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1", JSON.stringify({ on: ['visitors'] }));
  await new Promise((r) => setTimeout(r, 1600)); // the switches are kept in memory for a moment
  for (const width of [360, 1280]) {
    page = await open('admin', width);
    await page.goto(`${BASE}/admin/content?status=published`);
    const more = page.locator('.ct-more > summary').first();
    await more.waitFor({ timeout: 5000 });
    {
      await more.click();
      check(`${width}px: an open More menu does not widen the page`, await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0);
      await page.keyboard.press('Escape');
      check(`${width}px: Escape closes More and keeps focus on it`, await page.locator('details.ct-more[open]').count() === 0 && await page.evaluate(() => document.activeElement.parentElement.classList.contains('ct-more')));
      await more.click();
      if (width >= 1100) {
        for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
        check(`${width}px: More closes when focus leaves it`, await page.locator('details.ct-more[open]').count() === 0);
      } else {
        // The choices are part of the row here: a press further down must still land.
        const second = page.locator('.ct-more > summary').nth(1);
        await second.click();
        check(`${width}px: a press on a later row still works with More open above it`, await page.evaluate(() => [...document.querySelectorAll('details.ct-more')].map((d) => d.open).join().startsWith('false,true')));
      }
    }
    await page.context().close();
  }
  run('DELETE FROM feature_settings');

  // Going back up the list, focus is never under the bulk bar (or the bottom bar), ticked or not.
  for (const [width, height] of [[390, 780], [768, 1024], [900, 700], [1023, 600], [1023, 768], [1280, 800]]) {
    for (const ticks of [0, 3]) {
      page = await open('admin', width);
      await page.setViewportSize({ width, height });
      await page.goto(`${BASE}/admin/content`);
      for (let i = 0; i < ticks; i++) await page.locator('.ct-row input.bulk-item').nth(i).check();
      let hidden = 0, seen = 0;
      const look = async (key) => {
        await page.keyboard.press(key);
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const v = await page.evaluate(() => { const e = document.activeElement; if (!e?.closest('.ct-row')) return null; const r = e.getBoundingClientRect(); let n = 0; for (const x of [.1, .5, .9]) for (const y of [.1, .5, .9]) { const at = document.elementFromPoint(r.left + r.width * x, r.top + r.height * y); if (at && !at.closest('.bulk-bar, .nd-bar') && at.closest('.ct-row')) n++; } return n; });
        if (v !== null) { seen++; if (v < 5) hidden++; }
      };
      await page.locator('.ct-row .ct-title').nth(18).focus();
      for (let i = 0; i < 50; i++) await look('Shift+Tab');
      for (let i = 0; i < 30; i++) await look('Tab');
      check(`${width}x${height}, ${ticks} ticked: focus is never hidden behind a bar`, seen > 30 && hidden === 0, `${hidden} of ${seen}`);
      await page.context().close();
    }
  }

  page = await open('admin', 390, { javaScriptEnabled: false });
  await page.goto(`${BASE}/admin/content`);
  await page.locator('main input[name=q]').fill('adopted');
  await Promise.all([page.waitForURL(/q=adopted/), page.getByRole('button', { name: 'Search' }).click()]);
  check('no JavaScript: search works', await page.locator('.ct-row').count() === 3, String(await page.locator('.ct-row').count()));
  await page.locator('.ct-search summary').click();
  await page.locator('.ct-filters select[name=section]').selectOption('youth');
  await Promise.all([page.waitForURL(/section=youth/), page.getByRole('button', { name: 'Apply' }).click()]);
  check('no JavaScript: a filter applies and its panel stays open', await page.locator('.ct-row').count() === 1 && await page.locator('.ct-search details[open]').count() === 1);
  await Promise.all([page.waitForURL((u) => !u.search.includes('youth')), page.locator('.ct-clear').click()]);
  await page.locator('.ct-row input.bulk-item').first().check();
  await Promise.all([page.waitForURL(/\/admin\/bulk/), page.locator('button[value=unpublish]').click()]);
  check('no JavaScript: ticking goes to a confirmation', await page.locator('input[name=step][value=run]').count() + await page.locator('.admin-error').count() > 0);
  await page.context().close();

  if (shots) {
    for (const width of [390, 1280]) {
      const shoot = async (who, url, name, act) => {
        const p = await open(who, width);
        await p.goto(BASE + url);
        if (act) await act(p);
        await p.screenshot({ path: path.join(shots, `${name}-${width}.png`), fullPage: true });
        await p.context().close();
      };
      await shoot('admin', '/admin/content', 'all');
      await shoot('admin', '/admin/content?section=news&status=drafts', 'filtered');
      await shoot('admin', '/admin/content', 'ticked', async (p) => { for (const i of [0, 1, 2]) await p.locator('.ct-row input.bulk-item').nth(i).check(); });
      await shoot('admin', '/admin/content?q=no-such-thing', 'empty');
      await shoot('writer', '/admin/content', 'contributor');
    }
  }
  check('no script errors', problems.length === 0, problems.join('; '));
  await b.close();
}

try {
  seed();
  if (!(await start(ROOT, PORT, dataDir))) throw new Error('the server did not start: ' + logs.join(''));
  section('the same works as the current lists'); await agreement();
  section('filters and sorts'); await filters();
  section('hostile addresses'); await hostile();
  section('the way back'); await wayBack();
  section('bulk'); await bulk();
  section('thumbnails and Home'); await thumbnails();
  section('see-as'); await seeAs();
  section('2,000 items'); await big();
  section('browser'); await browser();
  const bad = logs.join('').split('\n').filter((l) => /TypeError|\[ERROR\]|uncaught|SQLite error|could not read/i.test(l));
  check('the server logged no errors', bad.length === 0, bad.slice(0, 3).join(' | '));
} catch (err) {
  fails++;
  console.log('FAIL  the suite stopped: ' + (err?.stack || err));
} finally {
  for (const s of servers) s.kill();
  db?.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
