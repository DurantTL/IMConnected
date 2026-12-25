#!/usr/bin/env node
// Issue #186: the editorial calendar. (1) The pure day, month and address rules, (2) against the BUILT server with its
// clock set to 2026-12-24: every kind of entry for every role, nothing of a draft a person may not open (not even in a
// count), America/Chicago days across both clock changes and the year end, hostile addresses, busy days, filters, every
// link opening, and no write to the database, (3) a real browser with and without JavaScript: keyboard order, 44px
// targets, one calendar at a time, axe, 390, 768 and 1280px, (4) query plans and times with 5,000 stories and 2,000
// drafts. Throwaway DATA_DIR, synthetic data only, no network.
//   npm run build
//   node scripts/test-calendar.mjs            # from the repo root; PORT (default 4686)
// Optional: PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1, AXE_JS, VERBOSE=1 (also prints the query plans).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import * as C from '../src/lib/calendar-dates.ts';

// The background matching of older photos writes app_state a few seconds after a start; this suite compares whole tables.
process.env.PHOTO_TWINS_DELAY_MS ||= '3600000';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 4686);
const BASE = `http://localhost:${PORT}`;
const NOW = '2026-12-24T18:00:00Z'; // Thursday noon in Chicago
const offset = Date.parse(NOW) - Date.now();
const now = () => Date.now() + offset;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-calendar-'));
let passes = 0, fails = 0, server, db, browser, vite;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ================= (1) pure =================
function pure() {
  const at = (iso) => Date.parse(iso);
  const view = (query, when = NOW) => C.readCalendarView(new URLSearchParams(query), at(when));
  const here = JSON.stringify({ month: '2026-12', day: '', hide: [], today: '2026-12-24' });
  const hostile = ['', 'month=', 'month=2026-13', 'month=2026-00', 'month=26-12', 'month=2026-12-01', 'month=1999-12', 'month=2032-01', 'month=0000-01', 'month=999999999999-01',
    'month=%3Cscript%3E', 'month[]=2026-01', 'month=2026-01%27%20OR%201=1', 'day=2026-02-30', 'day=2025-02-29', 'day=9999-12-31', 'day=1999-12-31', 'day=x', 'day=2026-12-24T00:00', 'day=%00', 'hide=%3Cimg%3E', 'hide=all', `month=${'9'.repeat(5000)}`];
  for (const h of hostile) check(`address ${h.slice(0, 40)} falls back to the current month`, JSON.stringify(view(h)) === here, JSON.stringify(view(h)));
  check('the first and last months of the range are accepted', view('month=2000-01').month === '2000-01' && view('month=2031-12').month === '2031-12' && view('day=2031-12-31').day === '2031-12-31');
  check('a bad day falls back to a good month', view('day=2027-02-30&month=2027-02').month === '2027-02' && view('day=2027-02-30&month=2027-02').day === '');
  check('a day wins over a month and sets it', view('day=2028-02-29&month=2027-01').month === '2028-02' && view('day=2028-02-29').day === '2028-02-29');
  check('hide keeps only known kinds, in a fixed order', view('hide=published,due,due,bogus,<x>').hide.join() === 'due,published');
  check('the address is rebuilt from the checked view', C.calendarHref(view('month=2027-03&hide=issues,scheduled&x=%3Cscript%3E')) === '/admin/calendar?month=2027-03&hide=scheduled,issues' && C.calendarHref(view('day=2027-03-14')) === '/admin/calendar?day=2027-03-14');
  check('today is the Chicago day, not the UTC one', view('', '2027-01-01T05:59:00Z').today === '2026-12-31' && view('', '2027-01-01T05:59:00Z').month === '2026-12' && view('', '2027-01-01T06:00:00Z').month === '2027-01');
  check('months add across year ends', C.addMonths('2026-12', 1) === '2027-01' && C.addMonths('2027-01', -1) === '2026-12' && C.addDays('2026-12-31', 1) === '2027-01-01' && C.addDays('2028-03-01', -1) === '2028-02-29');
  const hours = (d) => (C.dayStartMs(C.addDays(d, 1)) - C.dayStartMs(d)) / 3_600_000;
  check('the day the clocks go forward has 23 hours', C.dayStartMs('2027-03-14') === at('2027-03-14T06:00:00Z') && hours('2027-03-14') === 23, String(hours('2027-03-14')));
  check('the day the clocks go back has 25 hours', C.dayStartMs('2027-11-07') === at('2027-11-07T05:00:00Z') && hours('2027-11-07') === 25, String(hours('2027-11-07')));
  let bad = 0;
  for (let d = '2026-01-01'; d < '2029-01-01'; d = C.addDays(d, 1)) if (![23, 24, 25].includes(hours(d))) bad++;
  check('every day of three years is 23, 24 or 25 hours', bad === 0, String(bad));
  const weeks = C.monthWeeks('2026-12');
  check('weeks start on Sunday: December 2026 begins on a Tuesday', weeks[0].join() === ',,2026-12-01,2026-12-02,2026-12-03,2026-12-04,2026-12-05' && weeks.every((w) => w.length === 7) && weeks.flat().filter(Boolean).length === 31);
  check('a month that starts on Sunday has no blank cell first', C.monthWeeks('2026-11')[0][0] === '2026-11-01');
  check('the repeated hour says which one it is', C.clockTime(at('2027-11-07T06:30:00Z')) === '1:30 AM CDT' && C.clockTime(at('2027-11-07T07:30:00Z')) === '1:30 AM CST' && C.clockTime(at('2027-01-01T05:30:00Z')) === '11:30 PM', C.clockTime(at('2027-11-07T06:30:00Z')));
}

// ================= data =================
const q = (sql, ...a) => db.prepare(sql).all(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const PEOPLE = {};
function person(name, role, access, sections = []) {
  const t = now();
  const id = Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)", `${name}@synthetic.invalid`, `Synthetic ${name}`, role, access, t, t, t).lastInsertRowid);
  for (const s of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, s);
  const token = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', createHash('sha256').update(token).digest('hex'), id, t, t, t + 6 * 86400000, t);
  PEOPLE[name] = { id, token };
}

function draft({ title, by = 'editor', source = 'editor', section: sec = 'news', status, due = null, publishAt = null, failCount = 0, eventDate, slug = null, extra = {} }) {
  const t = now();
  const id = Number(run(
    `INSERT INTO drafts (status, source, title, section, area, author, date, body, created_at, created_by, updated_at, review_state, due_date, publish_at, publish_at_by, publish_fail_count, announcement, slug, published_at, submitter_name, submitter_email, submitter_phone)
     VALUES (?, ?, ?, ?, ?, 'Synthetic Author', '2026-12-01', 'Synthetic body text.', ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    status ?? (source === 'editor' ? 'in_review' : 'new'), source, title, sec, sec === 'news' ? 'conference' : sec === 'youth' ? 'youth' : '', t, by ? PEOPLE[by].id : null, t, due, publishAt, publishAt ? PEOPLE.editor.id : null, failCount,
    eventDate ? JSON.stringify({ kind: 'event', eventDate, links: [] }) : null, slug, slug ? t : null,
    source === 'form' ? 'PRIVATE-SUBMITTER-NAME' : null, source === 'form' ? 'private-person@synthetic.invalid' : null, source === 'form' ? '515-555-0100' : null,
  ).lastInsertRowid);
  return id;
}
let storyN = 0;
function story({ title, date, eventDate, issue = null, status = 'live', sec = 'news', slug }) {
  storyN++;
  const s = slug ?? `synthetic-calendar-${storyN}`;
  run(`INSERT INTO stories (slug, title, section, area, author, date, body, status, source, published_at, updated_at, announcement, newsletter_issue)
       VALUES (?, ?, ?, ?, 'Synthetic Author', ?, 'Synthetic body text.', ?, 'editor', ?, ?, ?, ?)`,
    s, title, sec, sec === 'news' ? 'conference' : 'youth', date, status, now(), now(), eventDate ? JSON.stringify({ kind: 'event', eventDate, links: [] }) : null, issue);
  return s;
}
const issue = (number, date, title = '') => run('INSERT INTO newsletter_issues (number, date, title, created_at, updated_at) VALUES (?, ?, ?, 1, 1)', number, date, title);
const ms = (iso) => Date.parse(iso);

// Titles say who may see them: ALL (public), ADMIN (administrator and editors only), YOUTH (also the youth section
// editor), WRITER (also the Contributor who made it).
const PUBLIC = ['ALL published news', 'ALL published youth', 'ALL live event', 'ALL event today', 'ALL new year story', 'ALL issue story', 'Newsletter issue 7: ALL seventh'];
const HIDDEN_FROM_YOUTH = ['ADMIN news scheduled', 'ADMIN news stopped', 'ADMIN news due', 'ADMIN news event draft', 'ADMIN news event today', 'ADMIN news late', 'ADMIN form due'];
const YOUTH = ['YOUTH scheduled', 'YOUTH overdue', 'YOUTH event draft'];
const WRITER = ['WRITER scheduled and due', 'WRITER overdue', 'WRITER event draft'];
const ids = {};
function fixtures() {
  person('admin', 'admin', 'full');
  person('editor', 'editor', 'full');
  person('youth', 'editor', 'section', ['youth']);
  person('writer', 'editor', 'contributor');
  person('writer2', 'editor', 'contributor');

  story({ title: 'ALL published news', date: '2026-12-02', slug: 'all-news' });
  story({ title: 'ALL published youth', date: '2026-12-03', sec: 'youth' });
  story({ title: 'ALL live event', date: '2026-12-01', eventDate: '2026-12-26', slug: 'all-event' });
  story({ title: 'ALL event today', date: '2026-11-02', eventDate: '2026-12-24' });
  story({ title: 'ALL new year story', date: '2027-01-01' });
  story({ title: 'ALL past event story', date: '2026-10-01', eventDate: '2026-12-05' });
  story({ title: 'GONE unpublished story', date: '2026-12-02', status: 'unpublished' });
  story({ title: 'GONE unpublished event', date: '2026-12-02', eventDate: '2026-12-27', status: 'unpublished' });
  issue(7, '2026-12-08', 'ALL seventh');
  story({ title: 'ALL issue story', date: '2026-11-20', issue: 7 });
  issue(8, '2026-12-15', 'ADMIN unused issue'); // no live story: only an administrator has a page for it

  ids.sched = draft({ title: 'ADMIN news scheduled', publishAt: ms('2026-12-28T15:00:00Z') });
  draft({ title: 'ADMIN news stopped', publishAt: ms('2026-12-10T15:00:00Z'), failCount: 3 });
  draft({ title: 'ADMIN news due', due: '2026-12-28' });
  draft({ title: 'ADMIN news event draft', eventDate: '2026-12-29' });
  draft({ title: 'ADMIN news event today', eventDate: '2026-12-24' });
  draft({ title: 'ADMIN news late', publishAt: ms('2026-12-23T15:00:00Z'), failCount: 1 }); // its time has passed; one failure, still trying
  ids.form = draft({ title: 'ADMIN form due', by: null, source: 'form', due: '2026-12-11' });
  draft({ title: 'YOUTH scheduled', section: 'youth', publishAt: ms('2026-12-28T16:00:00Z') });
  draft({ title: 'YOUTH overdue', section: 'youth', due: '2026-12-21' });
  draft({ title: 'YOUTH event draft', section: 'youth', eventDate: '2026-12-30' });
  ids.writer = draft({ title: 'WRITER scheduled and due', by: 'writer', publishAt: ms('2026-12-28T17:30:00Z'), due: '2026-12-24' });
  draft({ title: 'WRITER overdue', by: 'writer', due: '2026-12-23' });
  draft({ title: 'WRITER event draft', by: 'writer', eventDate: '2026-12-31' });
  // Closed drafts have no due date to chase and no unpublished event.
  draft({ title: 'GONE rejected', by: 'writer', status: 'rejected', due: '2026-12-22', eventDate: '2026-12-29' });
  draft({ title: 'GONE published draft', by: 'writer', status: 'published', due: '2026-12-22', slug: 'gone-published', eventDate: '2026-12-29' });
  draft({ title: 'GONE past draft event', eventDate: '2026-12-20' });
  // An open draft of a live event on the same date adds nothing; on a new date it is shown as not published.
  draft({ title: 'GONE same date edit', slug: 'all-event', eventDate: '2026-12-26' });
  run("INSERT INTO draft_notes (draft_id, author_id, body, created_at) VALUES (?, ?, 'PRIVATE-NOTE-TEXT', 1)", ids.form, PEOPLE.editor.id);
  run("UPDATE drafts SET review_note = 'PRIVATE-REVIEW-NOTE' WHERE id = ?", ids.form);

  // The daylight saving changes and the year end. Each title says the Chicago day it belongs to.
  const moment = (title, iso) => draft({ title, publishAt: ms(iso) });
  moment('ADMIN nye 1130pm on 2026-12-31', '2027-01-01T05:30:00Z');
  moment('ADMIN spring 1130pm on 2027-03-13', '2027-03-14T05:30:00Z');
  moment('ADMIN spring 1130pm on 2027-03-14', '2027-03-15T04:30:00Z');
  moment('ADMIN spring midnight on 2027-03-15', '2027-03-15T05:00:00Z');
  moment('ADMIN fall first 130am on 2027-11-07', '2027-11-07T06:30:00Z');
  moment('ADMIN fall second 130am on 2027-11-07', '2027-11-07T07:30:00Z');
  moment('ADMIN fall 1130pm on 2027-11-07', '2027-11-08T05:30:00Z');
  moment('ADMIN month end 1130pm on 2027-04-30', '2027-05-01T04:30:00Z');
}

// ================= server and requests =================
async function startServer() {
  server = spawn(process.execPath, ['--require', './scripts/test-clock-preload.cjs', 'dist/server/entry.mjs'], {
    cwd: ROOT,
    env: { ...process.env, TEST_NOW: new Date(now()).toISOString(), HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-calendar-auth-' + 's'.repeat(40), SCHEDULE_CHECK_MS: '100000000', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', NO_PROXY: 'localhost,127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/admin/login'); return true; } catch { await sleep(200); } }
  return false;
}
async function req(who, url, method = 'GET') {
  const headers = who ? { Cookie: `__Host-imc_session=${PEOPLE[who].token}` } : {};
  if (method !== 'GET') headers.Origin = BASE;
  const res = await fetch(BASE + url, { method, headers, redirect: 'manual' });
  return { status: res.status, loc: res.headers.get('location') ?? '', text: await res.text(), headers: res.headers };
}
const unesc = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&#34;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#38;/g, '&').replace(/&amp;/g, '&');
const mainOf = (html) => html.slice(html.indexOf('<main'), html.indexOf('</main>'));
const calendar = async (who, query = '') => {
  const r = await req(who, '/admin/calendar' + (query ? `?${query}` : ''));
  if (r.status !== 200) throw new Error(`calendar ${who} ${query}: ${r.status}`);
  return mainOf(r.text);
};
/** The entries of one day, from the month grid (not the phone list). */
function cell(html, day) {
  const grid = html.slice(html.indexOf('<table'), html.indexOf('</table>'));
  const found = new RegExp(`<td[^>]*data-day="${day}"[\\s\\S]*?</td>`).exec(grid);
  return found ? found[0] : '';
}
const entries = (html) => [...html.matchAll(/<li class="cal-entry cal-t-([a-z-]+)"[^>]*>\s*<a href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)]
  .map((m) => ({ type: m[1], href: unesc(m[2]), title: unesc(/class="cal-title" title="([^"]*)"/.exec(m[3])[1]), text: unesc(m[3].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim() }));
const titles = (html) => entries(html).map((e) => e.title);
const moreOf = (html) => Number(/>(\d+) more</.exec(html)?.[1] ?? 0);
/** Everything a person can see of one month: the month and each day's full view. */
async function wholeMonth(who, month, hide = '') {
  const tail = hide ? `&hide=${hide}` : '';
  const pages = [await calendar(who, `month=${month}${tail}`)];
  for (const day of C.monthDays(month)) pages.push(await calendar(who, `day=${day}${tail}`));
  return pages.join('\n');
}

// ================= (2) kinds, roles, links =================
async function rolesAndKinds() {
  const sees = {
    admin: [...PUBLIC, ...HIDDEN_FROM_YOUTH, ...YOUTH, ...WRITER, 'Newsletter issue 8: ADMIN unused issue'],
    editor: [...PUBLIC, ...HIDDEN_FROM_YOUTH, ...YOUTH, ...WRITER],
    youth: [...PUBLIC, ...YOUTH],
    writer: [...PUBLIC, ...WRITER],
    writer2: PUBLIC,
  };
  const everything = [...new Set(Object.values(sees).flat())];
  for (const [who, expected] of Object.entries(sees)) {
    const html = await wholeMonth(who, '2026-12') + (await calendar(who, 'day=2027-01-01')) + (await calendar(who, 'month=2026-11'));
    const missing = expected.filter((t) => !html.includes(t));
    const leaked = everything.filter((t) => !expected.includes(t) && html.includes(t));
    check(`${who}: everything they may open is there`, missing.length === 0, missing.join(' | '));
    check(`${who}: nothing they may not open is anywhere (entries, titles, labels, links)`, leaked.length === 0, leaked.join(' | '));
    check(`${who}: nothing closed, unpublished or past is listed`, !/GONE|ALL past event story<\/span>[\s\S]{0,40}Event/.test(html) && !titles(html).some((t) => t.startsWith('GONE')));
    check(`${who}: no submitter details, notes or email addresses`, !/PRIVATE|private-person|515-555-0100|@synthetic\.invalid/.test(html));
    const hidden = q('SELECT id, title FROM drafts').filter((d) => !expected.includes(d.title) && !d.title.startsWith('ADMIN '));
    check(`${who}: no link to a hidden draft`, hidden.every((d) => !html.includes(`href="/admin/drafts/${d.id}"`)));
    // Every entry's link opens for this person.
    const hrefs = [...new Set(entries(html).map((e) => e.href))];
    const broken = [];
    for (const href of hrefs) {
      const r = await req(who, href);
      if (r.status !== 200) broken.push(`${href} ${r.status}`);
    }
    check(`${who}: each of ${hrefs.length} entry links opens (200)`, hrefs.length > 3 && broken.length === 0, broken.join(' | '));
    const issueLinks = entries(html).filter((e) => e.type === 'issue').map((e) => e.href);
    check(`${who}: issues link to ${who === 'admin' ? 'Newsletter issues' : 'the public issue page'}`, issueLinks.length > 0 && issueLinks.every((h) => (who === 'admin' ? /^\/admin\/issues\?issue=\d+$/ : /^\/issues\/\d+\/$/).test(h)), issueLinks.join());
  }

  const month = await calendar('admin', 'month=2026-12');
  const all = await wholeMonth('admin', '2026-12');
  const find = (title) => entries(all).filter((e) => e.title === title);
  const types = (title) => [...new Set(find(title).map((e) => e.type))].sort().join();
  check('scheduled: the label, the Central time', types('ADMIN news scheduled') === 'scheduled' && find('ADMIN news scheduled')[0].text === 'Scheduled ADMIN news scheduled 9:00 AM Central', find('ADMIN news scheduled')[0]?.text);
  check('stopped schedule is marked in words', types('ADMIN news stopped') === 'stopped' && /^Schedule stopped .*Was set for 9:00 AM\. It will not publish until rescheduled$/.test(find('ADMIN news stopped')[0].text), find('ADMIN news stopped')[0]?.text);
  check('a schedule whose time has passed does not promise that time', find('ADMIN news late')[0]?.text === 'Scheduled ADMIN news late Was set for 9:00 AM; not published yet', find('ADMIN news late')[0]?.text);
  {
    // The app can't store such a date, and the draft's own page can't show it, so it exists only for this check.
    const odd = draft({ title: 'ADMIN news odd due', publishAt: ms('2026-12-19T15:00:00Z'), failCount: 3, due: '2027-13-01' });
    const html = await calendar('admin', 'month=2026-12');
    check('an impossible stored due date hides nothing', titles(html).includes('ADMIN news odd due') && titles(html).includes('ADMIN news scheduled') && !html.includes('could not be read'));
    run('DELETE FROM drafts WHERE id = ?', odd);
  }
  check('events happening today are listed, live and not published', entries(await calendar('admin', 'day=2026-12-24')).filter((e) => /event today/.test(e.title)).map((e) => `${e.type}:${e.title}`).join() === 'event:ALL event today,draft-event:ADMIN news event today');
  check('due date', types('ADMIN news due') === 'due' && find('ADMIN news due')[0].text === 'Due ADMIN news due');
  check('overdue says so in words', types('WRITER overdue') === 'overdue' && find('WRITER overdue')[0].text === 'Overdue WRITER overdue');
  check('a draft due today is not overdue, and both its entries say about the other', types('WRITER scheduled and due') === 'due,scheduled' && entries(cell(month, '2026-12-24')).some((e) => e.text === 'Due WRITER scheduled and due Also scheduled for Dec 28, 11:30 AM') && all.includes('11:30 AM Central; also due Dec 24'), JSON.stringify(entries(cell(month, '2026-12-24'))));
  check('published by its public date', types('ALL published news') === 'published' && titles(cell(month, '2026-12-02')).join() === 'ALL published news', titles(cell(month, '2026-12-02')).join());
  check('a live event on its event date, linking to the public page', titles(cell(month, '2026-12-26')).includes('ALL live event') && entries(cell(month, '2026-12-26'))[0].type === 'event' && entries(cell(month, '2026-12-26'))[0].href === '/stories/all-event/' && entries(cell(month, '2026-12-26')).length === 1);
  check('a draft event is marked as not published', types('WRITER event draft') === 'draft-event' && find('WRITER event draft')[0].text.startsWith('Event, not published '));
  check('the issue on the day it was sent', titles(cell(month, '2026-12-08')).join() === 'Newsletter issue 7: ALL seventh');
  check('a past event is not "upcoming"', !entries(all).some((e) => e.title === 'ALL past event story' && e.type === 'event'));
  // A changed date on the open draft of a live event shows both.
  run("UPDATE drafts SET announcement = ? WHERE title = 'GONE same date edit'", JSON.stringify({ kind: 'event', eventDate: '2027-01-09', links: [] }));
  check('an unpublished new date for a live event is shown as not published', entries(await calendar('admin', 'day=2027-01-09')).map((e) => e.type).join() === 'draft-event');
  run("UPDATE drafts SET announcement = ? WHERE title = 'GONE same date edit'", JSON.stringify({ kind: 'event', eventDate: '2026-12-26', links: [] }));
  check('today is marked in words, once in each layout', (month.match(/cal-today-word[^>]*>Today</g) ?? []).length === 2 && /data-day="2026-12-24"[\s\S]{0,400}>Today</.test(month));
  check('each day has its full name', month.includes('Thursday, December 24, 2026') && month.includes('Tuesday, December 1, 2026'));
  check('column headers, Sunday first', [...month.matchAll(/<th scope="col" abbr="(\w+)"/g)].map((m) => m[1]).join() === 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday');
  check('read only: no form, control or script in the page', !/<(form|button|input|select|textarea|script)\b/i.test(month) && !/<(form|button|input|select|textarea|script)\b/i.test(await calendar('admin', 'day=2026-12-28')));
  const nav = (await req('writer', '/admin/calendar')).text;
  check('every role has Calendar in the menu, marked current', /<a href="\/admin\/calendar" title="Calendar" aria-current="page"/.test(nav) && /href="\/admin\/calendar"/.test((await req('youth', '/admin/my-work')).text));
  const out = await req(null, '/admin/calendar?month=2027-03&hide=due');
  check('signed out goes to sign-in, remembering the checked address', out.status === 302 && out.loc === '/admin/login' && decodeURIComponent(out.headers.get('set-cookie') ?? '').includes('__Host-imc_next=/admin/calendar?month=2027-03&hide=due'), out.headers.get('set-cookie') ?? '');
  check('the page is never cached or indexed', (await req('admin', '/admin/calendar')).headers.get('cache-control') === 'no-store');
  section('kinds, roles and links');
}

// ================= days across the clock changes and the year =================
async function chicago() {
  const want = q("SELECT title FROM drafts WHERE title LIKE 'ADMIN % on 20%'").map((r) => r.title);
  let wrong = [];
  for (const title of want) {
    const day = title.slice(-10);
    const month = await calendar('admin', `month=${day.slice(0, 7)}`);
    const dayView = await calendar('admin', `day=${day}`);
    const inCell = titles(cell(month, day)).includes(title) || moreOf(cell(month, day)) > 0;
    const around = [C.addDays(day, -1), C.addDays(day, 1)];
    let elsewhere = false;
    for (const d of around) elsewhere ||= titles(await calendar('admin', `day=${d}`)).includes(title);
    if (!inCell || !titles(dayView).includes(title) || elsewhere) wrong.push(title);
  }
  check(`each of ${want.length} late-night and clock-change schedules is on its own Chicago day only`, want.length === 8 && wrong.length === 0, wrong.join(' | '));
  const fall = entries(await calendar('admin', 'day=2027-11-07')).map((e) => e.text);
  check('the repeated hour is told apart, in order', fall.length === 3 && fall[0].includes('1:30 AM CDT') && fall[1].includes('1:30 AM CST') && fall[2].includes('11:30 PM'), fall.join(' | '));
  check('11:30 PM on December 31 is in December, not January', (await calendar('admin', 'month=2026-12')).includes('nye 1130pm') && !(await calendar('admin', 'month=2027-01')).includes('nye 1130pm'));
  check('11:30 PM on April 30 is in April, not May', (await calendar('admin', 'month=2027-04')).includes('month end') && !(await calendar('admin', 'month=2027-05')).includes('month end'));
  section('America/Chicago days');
}

// ================= navigation, filters, hostile addresses =================
const links = (html) => [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => ({ href: unesc(m[1]), text: unesc(m[2].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim() }));
const link = (html, start) => links(html).find((l) => l.text.startsWith(start))?.href;

async function filters() {
  let page = await calendar('admin', 'month=2026-12&hide=due');
  check('Previous, Next and Today keep the filters', link(page, '← Previous') === '/admin/calendar?month=2026-11&hide=due' && link(page, 'Next') === '/admin/calendar?month=2027-01&hide=due' && link(page, 'Today') === '/admin/calendar?month=2026-12&hide=due', JSON.stringify(links(page).slice(0, 8)));
  const day = await calendar('admin', 'day=2026-12-31&hide=due,issues');
  check('in the day view they step by day and keep the filters', link(day, '← Previous') === '/admin/calendar?day=2026-12-30&hide=due,issues' && link(day, 'Next') === '/admin/calendar?day=2027-01-01&hide=due,issues' && link(day, 'Today') === '/admin/calendar?day=2026-12-24&hide=due,issues' && link(day, 'Back to December 2026') === '/admin/calendar?month=2026-12&hide=due,issues');
  const first = await calendar('admin', 'month=2000-01'), last = await calendar('admin', 'month=2031-12'), lastDay = await calendar('admin', 'day=2031-12-31');
  check('the range ends in plain words instead of a dead link', first.includes('No earlier month') && !link(first, '← Previous') && last.includes('No later month') && !link(last, 'Next') && lastDay.includes('No later day'));
  const labels = { scheduled: ['scheduled', 'stopped'], due: ['due', 'overdue'], events: ['event', 'draft-event'], issues: ['issue'], published: ['published'] };
  const everyType = async (hide) => new Set(entries(await wholeMonth('admin', '2026-12', hide)).map((e) => e.type));
  const full = await everyType('');
  check('December has every kind and both of each pair', Object.values(labels).flat().every((t) => full.has(t)), [...full].join());
  for (const [kind, types] of Object.entries(labels)) {
    const left = await everyType(kind);
    check(`turning off ${kind} removes exactly that`, types.every((t) => !left.has(t)) && left.size === full.size - types.length, [...left].join());
  }
  page = await calendar('admin', 'month=2026-12');
  const off = links(page).find((l) => l.text.startsWith('✓Due dates on'))?.href;
  check('a filter is a link that turns one kind off', off === '/admin/calendar?month=2026-12&hide=due', JSON.stringify(links(page).slice(3, 9)));
  const back = await calendar('admin', 'month=2026-12&hide=due,events');
  check('...and back on, keeping the others; Show everything clears them', links(back).find((l) => l.text.startsWith('Due dates off'))?.href === '/admin/calendar?month=2026-12&hide=events' && link(back, 'Show everything') === '/admin/calendar?month=2026-12');
  check('a cross reference to a turned-off kind is gone', !(await wholeMonth('admin', '2026-12', 'scheduled')).includes('Also scheduled') && !(await wholeMonth('admin', '2026-12', 'due')).includes('also due'));
  const none = await calendar('admin', 'month=2026-12&hide=scheduled,due,events,issues,published');
  check('everything off says so', none.includes('Every kind of entry is turned off') && entries(none).length === 0);
  const empty = await calendar('writer2', 'month=2029-05');
  check('an empty month says so, in words', empty.includes('Nothing is on the calendar for May 2029.') && entries(empty).length === 0);
  check('...and so does an empty day', (await calendar('writer2', 'day=2029-05-02')).includes('Nothing is on the calendar for this day.'));
  check('the key explains every label', ['Scheduled', 'Schedule stopped', 'Due', 'Overdue', 'Event', 'Event, not published', 'Issue', 'Published'].every((w) => empty.includes(`>${w}</dt>`)));

  const current = await calendar('editor', '');
  for (const query of ['month=2026-13', 'month=%3Cscript%3Ealert(1)%3C%2Fscript%3E', 'month=1999-12', 'month=9999-12', 'month=2026-12%27%20OR%201%3D1--', 'day=2026-02-30', 'day=%3Cimg%20src%3Dx%3E', 'hide=%3Cb%3Ehostile%3C%2Fb%3E', 'evil=%3Cscript%3E', `month=${'7'.repeat(4000)}`, 'month[]=1', 'day=9999-99-99&month=x']) {
    const r = await req('editor', `/admin/calendar?${query}`);
    check(`hostile address ${query.slice(0, 40)} shows the current month and echoes nothing`, r.status === 200 && mainOf(r.text) === current && !/alert\(1\)|hostile|OR 1=1|77777777/.test(r.text), String(r.status));
  }
  section('navigation, filters and addresses');
}

// ================= busy days =================
async function busy() {
  for (let i = 1; i <= 9; i++) story({ title: `ALL busy story ${i}`, date: '2027-02-10' });
  for (let i = 1; i <= 4; i++) draft({ title: `ADMIN busy due ${i}`, due: '2027-02-10' });
  draft({ title: 'WRITER busy due', by: 'writer', due: '2027-02-10' });
  draft({ title: 'ADMIN busy scheduled', publishAt: ms('2027-02-10T15:00:00Z') });
  draft({ title: 'ADMIN busy event', eventDate: '2027-02-10' });
  issue(9, '2026-09-10', 'ALL ninth');
  const day = '2027-02-10';
  for (const [who, total] of [['admin', 16], ['writer', 10], ['writer2', 9], ['youth', 9]]) {
    const month = await calendar(who, 'month=2027-02');
    const shown = entries(cell(month, day)).length, more = moreOf(cell(month, day));
    check(`${who}: a busy day shows 3 and "${total - 3} more"`, shown === 3 && more === total - 3, `${shown} + ${more}`);
    const all = await calendar(who, `day=${day}`);
    check(`${who}: the day view has all ${total}`, entries(all).length === total && all.includes(`${total} entries`), String(entries(all).length));
  }
  const month = await calendar('admin', 'month=2027-02');
  check('what needs doing comes first', entries(cell(month, day)).map((e) => e.type).join() === 'scheduled,due,due', entries(cell(month, day)).map((e) => e.type).join());
  check('"n more" opens that day, filters kept, and says which day', link(cell(await calendar('admin', 'month=2027-02&hide=due'), day), '8 more') === '/admin/calendar?day=2027-02-10&hide=due' && month.includes('open all of Wednesday, February 10'));

  // Nothing a person may not open changes their page: not a count, not a label, not a byte.
  const views = ['month=2026-12', 'month=2027-02', 'day=2027-02-10', 'day=2026-12-28', 'month=2027-03', 'month=2027-02&hide=published'];
  const snap = async (who) => { const out = []; for (const v of views) out.push((await req(who, `/admin/calendar?${v}`)).text); return out; };
  const before = { writer: await snap('writer'), youth: await snap('youth') };
  const added = [];
  for (let i = 0; i < 12; i++) {
    added.push(draft({ title: `ADMIN later hidden ${i}`, due: i % 2 ? '2027-02-10' : '2026-12-28', eventDate: i % 3 ? '2027-02-10' : '2027-03-20' }));
    added.push(draft({ title: `ADMIN later hidden scheduled ${i}`, publishAt: ms('2027-02-10T18:00:00Z'), failCount: i % 2 ? 3 : 0, by: 'writer2' }));
  }
  issue(10, '2026-12-16', 'ADMIN later unused');
  for (const who of ['writer', 'youth']) {
    const after = await snap(who);
    check(`${who}: 24 hidden drafts and an unused issue change nothing at all`, after.every((t, i) => t === before[who][i]), after.findIndex((t, i) => t !== before[who][i]).toString());
  }
  run("DELETE FROM drafts WHERE title LIKE 'ADMIN later%'");
  run('DELETE FROM newsletter_issues WHERE number = 10');

  draft({ title: `ADMIN ${'Unbrokenverylongtitle'.repeat(12)}`, due: '2027-02-11' });
  draft({ title: '<img src=x onerror=alert(1)> ADMIN "quoted" & more', due: '2027-02-12' });
  draft({ title: '   ', due: '2027-02-12' });
  const odd = await calendar('admin', 'month=2027-02');
  check('titles are escaped, the full title is on the link, an empty one is named', !/>\s*<img src=x/.test(odd) && odd.includes('&lt;img src=x onerror=alert(1)') && titles(cell(odd, '2027-02-12')).includes('<img src=x onerror=alert(1)> ADMIN "quoted" & more') && titles(cell(odd, '2027-02-12')).includes('Untitled draft'), titles(cell(odd, '2027-02-12')).join(' | '));
  section('busy days and privacy');
}

// ================= read only =================
function state() {
  const tables = q("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'stories_fts%' AND name <> 'sessions' ORDER BY name").map((r) => r.name);
  const files = [];
  const walk = (d) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : files.push(path.join(d, e.name)); };
  walk(path.join(scratch, 'uploads')); walk(path.join(scratch, 'media'));
  return JSON.stringify([tables.map((t) => [t, q(`SELECT * FROM ${t}`)]), files]);
}
async function readOnly() {
  const before = state();
  const version = () => q('PRAGMA data_version')[0].data_version;
  for (const who of Object.keys(PEOPLE)) {
    for (const query of ['', 'month=2027-02', 'day=2027-02-10', 'month=2026-12&hide=due', 'month=junk', 'day=2026-12-24']) await req(who, `/admin/calendar?${query}`);
  }
  for (const method of ['POST', 'PUT', 'DELETE']) await req('admin', '/admin/calendar?month=2027-02', method);
  check('browsing (and posting to) the calendar writes nothing but the session’s last-seen time', state() === before, String(version()));
  check('no server error was logged', !/\[calendar\]|TypeError|SQLITE|Error:/.test(logs.join('')), logs.join('').slice(-500));
  section('read only');
}

// ================= (3) browser =================
async function browserChecks() {
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'));
  const { chromium } = require('playwright');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  const open = async (who, width, js) => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: js, bypassCSP: true });
    await ctx.addCookies([{ name: '__Host-imc_session', value: PEOPLE[who].token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', expires: Math.floor(Date.now() / 1000) + 3600 }]);
    return { ctx, page: await ctx.newPage() };
  };
  const views = [['month', 'admin', 'month=2026-12'], ['busy month', 'admin', 'month=2027-02'], ['busy day', 'admin', 'day=2027-02-10'], ['filtered', 'admin', 'month=2026-12&hide=due,published'], ['empty', 'writer2', 'month=2029-05'], ['contributor', 'writer', 'month=2026-12']];
  for (const js of [false, true]) {
    for (const width of [390, 768, 1280]) {
      const { ctx, page } = await open('admin', width, js);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      for (const [name, who, query] of views) {
        if (who !== 'admin' && !js) continue;
        const target = who === 'admin' ? { ctx, page } : await open(who, width, js);
        const p = target.page;
        await p.goto(`${BASE}/admin/calendar?${query}`, { waitUntil: 'networkidle' });
        const label = `${name} at ${width}${js ? '' : ' without JavaScript'}`;
        const m = await p.evaluate(() => {
          const main = document.querySelector('main');
          const shown = (el) => !!el && el.getClientRects().length > 0;
          const small = [...main.querySelectorAll('a')].filter(shown).filter((a) => { const r = a.getBoundingClientRect(); return !a.closest('p') && (r.height < 43.5 || r.width < 43.5); }).map((a) => a.textContent.trim().slice(0, 30));
          const ths = [...main.querySelectorAll('.cal-grid th')].filter(shown).map((t) => t.getBoundingClientRect().width);
          return {
            table: shown(main.querySelector('.cal-grid')), list: shown(main.querySelector('.cal-list')),
            wide: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
            spread: ths.length ? Math.max(...ths) - Math.min(...ths) : 0,
            inside: [...main.querySelectorAll('.cal-entry a')].filter(shown).every((a) => a.getBoundingClientRect().right <= a.parentElement.closest('td, li:not(.cal-entry), section').getBoundingClientRect().right + 1),
            small,
          };
        });
        check(`${label}: no sideways scroll, entries stay in their day, columns stay equal`, m.wide && m.inside && m.spread <= 1.5, JSON.stringify(m));
        check(`${label}: every link is at least 44px`, m.small.length === 0, m.small.join(' | '));
        if (!name.includes('day')) check(`${label}: ${width >= 900 ? 'the table and not the list' : 'the day list and not the table'}`, width >= 900 ? m.table && !m.list : !m.table && (m.list || name === 'empty'), JSON.stringify([m.table, m.list]));
        if (js && name === views[0][0] && width === 1280) {
          const cdp = await p.context().newCDPSession(p);
          const { nodes } = await cdp.send('Accessibility.getFullAXTree');
          const links = nodes.filter((n) => n.role?.value === 'link' && !n.ignored && /ALL |ADMIN |Newsletter issue \d/.test(n.name?.value ?? ''));
          check(`${label}: a screen reader gets each entry's title once`, links.length > 3 && links.every((n) => !n.description?.value), `${links.length} ${links.find((n) => n.description?.value)?.description.value}`);
        }
        if (js && process.env.AXE_JS) {
          await p.addScriptTag({ path: process.env.AXE_JS });
          const found = await p.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`));
          check(`${label}: axe finds nothing`, found.length === 0, found.join(' | '));
        }
        if (who !== 'admin') await target.ctx.close();
      }
      check(`no script errors at ${width}`, errors.length === 0, errors.join(' | '));
      await ctx.close();
    }
  }
  // Keyboard, links only, without JavaScript.
  const { ctx, page } = await open('admin', 1280, false);
  await page.goto(`${BASE}/admin/calendar?month=2026-12`);
  await page.locator('.cal-nav a').first().focus();
  const order = [];
  let outline = true;
  for (let i = 0; i < 40; i++) {
    const f = await page.evaluate(() => {
      const el = document.activeElement;
      return { day: el.closest('td')?.dataset.day ?? '', nav: !!el.closest('.cal-nav'), filter: !!el.closest('.cal-filters'), outline: getComputedStyle(el).outlineStyle !== 'none' };
    });
    order.push(f.nav ? 'nav' : f.filter ? 'filter' : f.day || 'other');
    if (order.at(-1) !== 'other') outline &&= f.outline;
    await page.keyboard.press('Tab');
  }
  const days = order.filter((o) => /^\d/.test(o));
  check('Tab goes through month choice, filters, then the days in date order, with a visible outline', order.slice(0, 3).join() === 'nav,nav,nav' && order.slice(3, 8).join() === 'filter,filter,filter,filter,filter' && days.length > 5 && days.join() === [...days].sort().join() && outline, order.join());
  await page.locator('.cal-nav a', { hasText: 'Next' }).press('Enter');
  await page.waitForURL(/month=2027-01/);
  await page.locator('.cal-nav a', { hasText: 'Today' }).press('Enter');
  await page.waitForURL(/month=2026-12/);
  await page.goto(`${BASE}/admin/calendar?month=2027-02`);
  await page.locator('.cal-grid td[data-day="2027-02-10"] .cal-more').press('Enter');
  await page.waitForURL(/day=2027-02-10/);
  await page.locator('.cal-nav a', { hasText: 'Back to February 2027' }).press('Enter');
  await page.waitForURL(/month=2027-02/);
  check('Next, Today, "n more" and Back work by keyboard without JavaScript', true);
  const aria = await page.locator('.cal-grid').ariaSnapshot();
  check('a screen reader gets a table with seven column headers and named days', /- table /.test(aria) && ['Sunday', 'Saturday'].every((d) => aria.includes(`columnheader "${d}"`)) && aria.includes('Wednesday, February 10, 2027') && !aria.includes('list "February 2027, day by day"'), aria.slice(0, 300));
  await page.goto(`${BASE}/admin/calendar?month=2027-02`);
  check('a title that looks like markup stays text in the browser', (await page.locator('main img').count()) === 0 && (await page.locator('.cal-grid').textContent()).includes('<img src=x onerror=alert(1)>'));
  await ctx.close();
  section('browser');
}

// ================= (4) speed =================
async function speed() {
  db.exec('BEGIN');
  for (let i = 0; i < 5000; i++) {
    story({ title: `Bulk story ${i}`, date: C.addDays('2024-01-01', i % 1100), eventDate: i % 10 === 0 ? C.addDays('2026-12-01', i % 90) : undefined, sec: i % 3 ? 'news' : 'youth' });
  }
  for (let i = 0; i < 2000; i++) {
    const open = i % 4 !== 0;
    draft({ title: `Bulk draft ${i}`, by: i % 9 === 0 ? 'writer' : 'editor', section: i % 5 ? 'news' : 'youth', status: open ? 'in_review' : 'published', due: i % 2 ? C.addDays('2026-11-01', i % 200) : null, publishAt: open && i % 11 === 0 ? ms('2027-01-01T18:00:00Z') + (i % 120) * 86400000 : null, eventDate: i % 13 === 0 ? C.addDays('2026-12-01', i % 90) : undefined });
  }
  db.exec('COMMIT');
  const times = [];
  for (const who of ['admin', 'youth', 'writer']) {
    for (const query of ['month=2027-01', 'month=2026-12', 'day=2027-01-05']) {
      const taken = [];
      for (let i = 0; i < 5; i++) { const t = performance.now(); await calendar(who, query); taken.push(performance.now() - t); }
      taken.sort((a, b) => a - b);
      times.push([who, query, taken[2]]);
    }
  }
  console.log('median page time: ' + times.map(([w, v, t]) => `${w} ${v} ${t.toFixed(0)}ms`).join(', '));
  check('with 5,000 stories and 2,000 drafts every page is under 500ms', times.every(([, , t]) => t < 500), JSON.stringify(times));

  // The queries themselves: how many, how long, and how SQLite runs them.
  process.env.DATA_DIR = scratch;
  const { createServer } = await import('vite');
  vite = await createServer({ root: ROOT, configFile: false, server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
  const { getDb } = await vite.ssrLoadModule('/src/lib/db/index.ts');
  const { loadCalendar } = await vite.ssrLoadModule('/src/lib/calendar.ts');
  const live = getDb();
  const prepare = live.prepare.bind(live);
  const seen = [];
  live.prepare = (sql) => { seen.push(sql); return prepare(sql); };
  for (const who of ['admin', 'youth', 'writer']) {
    const actor = { ...q('SELECT id, role, access, status FROM users WHERE id = ?', PEOPLE[who].id)[0], sections: who === 'youth' ? ['youth'] : [] };
    seen.length = 0;
    const t = performance.now();
    loadCalendar(actor, { from: '2027-01-01', to: '2027-02-01', perDay: 3, hide: [], now: now() });
    const took = performance.now() - t;
    console.log(`queries for ${who}: ${seen.length} in ${took.toFixed(0)}ms`);
    check(`${who}: a month is six queries, however many entries (no N+1)`, seen.length === 6 && took < 250, `${seen.length} ${took}`);
    if (process.env.VERBOSE && who !== 'youth') {
      for (const sql of [...seen]) {
        const table = /FROM (drafts|stories|newsletter_issues) \w( |$)/.exec(sql.replace(/\n/g, ' '))?.[1];
        const binds = Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => '1');
        const stmt = prepare(sql);
        const t0 = performance.now();
        stmt.all(...binds);
        console.log(`  [${who}] ${table} (${(performance.now() - t0).toFixed(1)}ms with empty range): ${prepare('EXPLAIN QUERY PLAN ' + sql).all(...binds).map((r) => r.detail).join(' / ')}`);
      }
    }
  }
  section('speed');
}

try {
  pure();
  section('pure rules');
  // A database that has already adopted the archive, so only this test's synthetic rows exist.
  db = openDatabase(scratch);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  run("INSERT INTO app_state (key, value, updated_at) VALUES ('git_adopted_at', 'synthetic', 1)");
  fixtures();
  check('the server starts', await startServer());
  await rolesAndKinds();
  await chicago();
  await filters();
  await busy();
  await readOnly();
  await browserChecks();
  await speed();
} catch (err) {
  fails++;
  console.log('FAIL  test crashed', err);
} finally {
  if (browser) await browser.close();
  if (vite) await vite.close();
  server?.kill();
  db?.close();
  if (process.env.KEEP) console.log('kept ' + scratch);
  else fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
