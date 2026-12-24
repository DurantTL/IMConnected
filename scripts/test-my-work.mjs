#!/usr/bin/env node
// Issue #180: assignments, due dates, private notes and My work. (1) The America/Chicago day and the pure rules,
// (2) migration 046 on a populated database, (3) against the BUILT server: "Needs a new owner" in SQL agrees with
// permissions.canBeAssigned(), assignment and notes (refusals keep what was typed, concurrency, nothing moves the draft's
// version, approval, last changer or revisions), the lists and their filters, My work, where each sign-in lands, that
// none of it leaves the dashboard, and (4) in a real browser: no JavaScript, keyboard, a passkey sign-in, axe, 390 and
// 1280px. Throwaway DATA_DIR, synthetic data only, no network.
//   npm run build
//   node scripts/test-my-work.mjs            # from the repo root; PORT (default 4641)
// Optional: SHOTS=<folder> saves screenshots. PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1, AXE_JS.
// OLD_ROOT=<built checkout of an earlier version> also rolls back to it and forward again.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import * as P from '../src/lib/permissions.ts';
import { chicagoDay, isOverdue, NEEDS_OWNER_SQL } from '../src/lib/work-sql.ts';
import { hashPassword } from '../src/lib/auth/password.ts';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 4641);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.SHOTS || '';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-my-work-'));
let passes = 0, fails = 0, server, db, browser, vite;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ================= (1) pure =================
function pure() {
  const at = (iso) => Date.parse(iso);
  // Central Standard Time is UTC-6, Central Daylight Time UTC-5.
  check('a minute before midnight in Chicago is still that day (winter)', chicagoDay(at('2027-01-10T05:59:00Z')) === '2027-01-09');
  check('midnight in Chicago starts the next day (winter)', chicagoDay(at('2027-01-10T06:00:00Z')) === '2027-01-10');
  check('a minute before midnight (summer)', chicagoDay(at('2027-07-10T04:59:00Z')) === '2027-07-09');
  check('midnight (summer)', chicagoDay(at('2027-07-10T05:00:00Z')) === '2027-07-10');
  // Clocks go forward 2027-03-14 and back 2027-11-07.
  check('the day the clocks go forward begins at 06:00 UTC and ends at 05:00 UTC', chicagoDay(at('2027-03-14T06:00:00Z')) === '2027-03-14' && chicagoDay(at('2027-03-15T04:59:00Z')) === '2027-03-14' && chicagoDay(at('2027-03-15T05:00:00Z')) === '2027-03-15');
  check('the day the clocks go back begins at 05:00 UTC and ends at 06:00 UTC', chicagoDay(at('2027-11-07T05:00:00Z')) === '2027-11-07' && chicagoDay(at('2027-11-08T05:59:00Z')) === '2027-11-07' && chicagoDay(at('2027-11-08T06:00:00Z')) === '2027-11-08');
  check('due today is not overdue, even late in the evening', !isOverdue('2027-03-14', 'in_review', at('2027-03-15T04:59:00Z')));
  check('...and is overdue from Chicago midnight', isOverdue('2027-03-14', 'in_review', at('2027-03-15T05:00:00Z')) && isOverdue('2027-03-14', 'new', at('2027-03-16T05:00:00Z')));
  check('closed drafts and drafts with no date are never overdue', !isOverdue('2000-01-01', 'published') && !isOverdue('2000-01-01', 'rejected') && !isOverdue(null, 'new'));
  check('start page: Contributors My work, everyone else the lists (section editors included)', P.homePath({ id: 1, role: 'editor', access: 'contributor' }) === '/admin/my-work' && P.homePath({ id: 1, role: 'editor', access: 'section', sections: ['youth'] }) === '/admin' && P.homePath({ id: 1, role: 'editor', access: 'full' }) === '/admin' && P.homePath({ id: 1, role: 'admin' }) === '/admin' && P.homePath(null) === '/admin');
}

// ================= (2) migration 046 =================
function migration() {
  const dir = path.join(scratch, 'm046');
  const d = openDatabase(dir);
  const all = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));
  runMigrations(d, all.filter((m) => m.name < '046'));
  for (const email of ['a', 'b']) d.prepare("INSERT INTO users (email, name, role, access, status, created_at, updated_at) VALUES (?, ?, 'editor', 'full', 'active', 1, 1)").run(`${email}@synthetic.invalid`, email);
  for (const status of ['new', 'in_review', 'published', 'rejected']) d.prepare("INSERT INTO drafts (status, source, title, section, created_at, created_by, updated_at, review_state) VALUES (?, 'editor', ?, 'news', 1, 1, 7, 'approved')").run(status, status);
  const cols = 'id, status, source, title, section, created_by, updated_at, updated_by, review_state, review_version, publish_at';
  const before = JSON.stringify(d.prepare(`SELECT ${cols} FROM drafts ORDER BY id`).all());
  const applied = runMigrations(d, all);
  check('migration 046 applies on a populated database', applied.includes('046_work.sql'), applied.join());
  check('...changes nothing that existed', JSON.stringify(d.prepare(`SELECT ${cols} FROM drafts ORDER BY id`).all()) === before);
  check('...and nothing is assigned, due or noted', d.prepare('SELECT COUNT(*) n FROM drafts WHERE assignee_id IS NOT NULL OR due_date IS NOT NULL OR work_version <> 0').get().n === 0 && d.prepare('SELECT COUNT(*) n FROM draft_notes').get().n === 0);
  d.prepare('UPDATE drafts SET assignee_id = 2, assigned_by = 2 WHERE id = 1').run();
  d.prepare("INSERT INTO draft_notes (draft_id, author_id, body, created_at) VALUES (1, 2, 'Synthetic', 1), (2, 2, 'Synthetic', 1)").run();
  d.prepare('DELETE FROM users WHERE id = 2').run();
  check('a deleted account leaves its notes without an author and its drafts unassigned', d.prepare('SELECT COUNT(*) n FROM draft_notes WHERE author_id IS NULL').get().n === 2 && d.prepare('SELECT assignee_id a, assigned_by b FROM drafts WHERE id = 1').get().a === null);
  d.prepare('DELETE FROM drafts WHERE id = 1').run();
  check('a deleted draft takes its notes with it', d.prepare('SELECT COUNT(*) n FROM draft_notes').get().n === 1);
  d.close();
}

// ================= server and clients =================
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const PEOPLE = {};
const token = () => randomBytes(32).toString('base64url');
function person(name, role, access, sections = [], { session = true } = {}) {
  const now = Date.now();
  const id = Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)", `${name}@synthetic.invalid`, NAMES[name] ?? name, role, access, now, now, now).lastInsertRowid);
  for (const s of sections) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, s);
  PEOPLE[name] = { id };
  if (session) {
    const t = token();
    run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', createHash('sha256').update(t).digest('hex'), id, now, now, now + 6 * 86400000, now);
    PEOPLE[name].token = t;
  }
}
const NAMES = { admin: 'Avery Admin', editor: 'Ellis Editor', youth: 'Yael Youthlead', writer: 'Wren Writer', writer2: 'Robin Secondwriter' };

async function startServer(root = ROOT) {
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-my-work-auth-' + 's'.repeat(40), AGENT_API_TOKEN: 'made-up-agent-token-' + 'w'.repeat(24), PUBLISH_TOKEN: 'made-up-publish-token-' + 'w'.repeat(24), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', NO_PROXY: 'localhost,127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/admin/login'); return true; } catch { await sleep(200); } }
  return false;
}
async function stopServer() {
  const done = new Promise((r) => server.once('exit', r));
  server.kill();
  await done;
}

async function req(who, method, url, fields, headers = {}) {
  const h = { ...headers };
  if (who) h.Cookie = `__Host-imc_session=${PEOPLE[who].token}`;
  if (method !== 'GET') h.Origin = BASE;
  let body;
  if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  return { status: res.status, loc: res.headers.get('location') ?? '', text: await res.text(), cookies: res.headers.getSetCookie?.() ?? [] };
}
const get = (who, url) => req(who, 'GET', url);

const BODY = 'Synthetic body text for a My work test story, long enough to be published by anyone allowed to.';
let serial = 0;
function draft({ by = 'writer', source = 'editor', section = 'news', status, title, review, publishAt = null, assignee = null, due = null } = {}) {
  serial++;
  const now = Date.now() + serial;
  return Number(run(
    `INSERT INTO drafts (status, source, title, section, area, author, date, body, created_at, created_by, updated_at, review_state, publish_at, publish_at_by, assignee_id, due_date)
     VALUES (?, ?, ?, ?, ?, 'Synthetic Author', '2026-10-01', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    status ?? (source === 'editor' ? 'in_review' : 'new'), source, title ?? `Synthetic draft ${serial}`, section, section === 'news' ? 'conference' : section === 'youth' ? 'youth' : '', BODY, now,
    by ? PEOPLE[by].id : null, now, review ?? (source === 'editor' ? 'draft' : 'submitted'), publishAt, publishAt ? PEOPLE.editor.id : null, assignee ? PEOPLE[assignee].id : null, due,
  ).lastInsertRowid);
}
const row = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const notesUrl = (id) => `/admin/drafts/${id}/notes`;
const assign = (who, id, assignee, due = '', version = row(id).work_version) => req(who, 'POST', notesUrl(id), { op: 'assign', work_version: String(version), assignee: assignee ? String(PEOPLE[assignee]?.id ?? assignee) : '', due });
const note = (who, id, text) => req(who, 'POST', notesUrl(id), { op: 'note', note: text });
const item = (id) => {
  const r = row(id);
  return { createdBy: r.created_by, source: r.source, status: r.status, everLive: [r.slug, r.published_commit, r.published_at, r.unpublished_at, r.submitter_notified_at].some((v) => v != null), scheduled: r.publish_at != null && r.publish_fail_count < 3, section: r.section, reviewState: r.review_state };
};
const actor = (name) => ({ ...one('SELECT id, role, access, status FROM users WHERE id = ?', PEOPLE[name].id), sections: q('SELECT section FROM user_sections WHERE user_id = ?', PEOPLE[name].id).map((r) => r.section) });
const needsOwner = (id) => !!one(`SELECT 1 x FROM drafts d WHERE d.id = ? AND ${NEEDS_OWNER_SQL}`, id);
const unesc = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&#34;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const main = (html) => html.slice(html.indexOf('<main'), html.indexOf('</main>'));

// ================= (3a) "Needs a new owner" agrees with the rules =================
function parity() {
  person('spare', 'editor', 'contributor', [], { session: false });
  const shapes = [
    { access: 'full' }, { role: 'admin', access: 'contributor' }, { access: 'contributor' }, { access: 'odd' }, { access: 'section', sections: ['youth'] }, { access: 'section', sections: ['news', 'youth'] },
    { access: 'section', sections: ['bogus'] }, { access: 'section', sections: ['columns'] }, { access: 'full', status: 'disabled' }, { access: 'full', status: 'invited' },
  ];
  const variants = [
    {}, { by: 'spare' }, { by: 'spare', review: 'submitted' }, { by: 'spare', review: 'approved' }, { by: 'spare', review: 'changes' }, { by: 'spare', publishAt: 9e15 }, { by: 'spare', section: 'youth' },
    { by: 'spare', source: 'form' }, { by: null, source: 'agent' }, { section: 'youth' }, { section: 'features' }, { by: 'spare', live: true }, { by: 'spare', stopped: true }, { status: 'published' }, { status: 'rejected' }, { by: 'spare', status: 'published' },
  ];
  let wrong = 0, total = 0, yes = 0;
  for (const variant of variants) {
    const id = draft({ by: 'editor', ...variant, assignee: 'spare' });
    if (variant.live) run("UPDATE drafts SET slug = ?, published_at = 1 WHERE id = ?", `synthetic-parity-${id}`, id);
    if (variant.stopped) run('UPDATE drafts SET publish_at = 1, publish_fail_count = 3 WHERE id = ?', id);
    for (const shape of shapes) {
      run('UPDATE users SET role = ?, access = ?, status = ? WHERE id = ?', shape.role ?? 'editor', shape.access, shape.status ?? 'active', PEOPLE.spare.id);
      run('DELETE FROM user_sections WHERE user_id = ?', PEOPLE.spare.id);
      for (const s of shape.sections ?? []) run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', PEOPLE.spare.id, s);
      const open = ['new', 'in_review'].includes(row(id).status);
      const fits = P.canBeAssigned(actor('spare'), item(id));
      total++;
      if (needsOwner(id)) yes++;
      if (needsOwner(id) !== (open && !fits)) { wrong++; if (wrong < 5) console.log('mismatch', JSON.stringify(variant), JSON.stringify(shape), fits); }
    }
    run('DELETE FROM drafts WHERE id = ?', id);
  }
  check(`the SQL "Needs a new owner" agrees with canBeAssigned() in ${total} cases`, wrong === 0 && yes > 30 && yes < total - 30, `${wrong} wrong, ${yes} need one`);
  run('DELETE FROM user_sections WHERE user_id = ?', PEOPLE.spare.id);
  run('DELETE FROM users WHERE id = ?', PEOPLE.spare.id);
  delete PEOPLE.spare;
}

// ================= (3b) assigning =================
const workCols = ['assignee_id', 'assigned_by', 'assigned_at', 'due_date', 'work_version'];
const content = (id) => JSON.stringify([Object.entries(row(id)).filter(([k]) => !workCols.includes(k)), one('SELECT COUNT(*) n FROM draft_revisions WHERE draft_id = ?', id).n]);

/** The assignment form as a browser would post it back untouched: hidden fields, the selected option and the date. */
function formOf(html) {
  const form = /<form[^>]*id="assign-form"[\s\S]*?<\/form>/.exec(html)[0];
  const fields = Object.fromEntries([...form.matchAll(/<input[^>]*name="(\w+)"[^>]*>/g)].map((m) => [m[1], /value="([^"]*)"/.exec(m[0])?.[1] ?? '']));
  const options = [...form.matchAll(/<option value="([^"]*)"([^>]*)>/g)];
  fields.assignee = (options.find((o) => /\sselected/.test(o[2])) ?? options[0])[1];
  return fields;
}

async function refusedThenSaved() {
  const save = (id, fields) => req('editor', 'POST', notesUrl(id), fields);
  const uid = (name) => String(PEOPLE[name].id);
  // 1. A stale page: only the due date was changed.
  let id = draft({ title: 'Synthetic refused stale' });
  let form = formOf((await get('editor', notesUrl(id))).text);
  await assign('admin', id, 'admin', '');
  let r = await save(id, { ...form, due: '2027-08-01' });
  let back = formOf(r.text);
  check('stale: the refused page selects who it is assigned to now, and keeps only the changed date', r.status === 409 && back.assignee === uid('admin') && back.due === '2027-08-01', `${r.status} ${back.assignee} ${back.due}`);
  r = await save(id, back);
  check('stale: saving again stores the date and leaves the other person’s assignment', r.status === 303 && row(id).assignee_id === PEOPLE.admin.id && row(id).due_date === '2027-08-01', `${r.status} ${row(id).assignee_id}`);
  // ...and a person they did choose is offered again, while the date they didn't touch is the current one.
  form = formOf((await get('editor', notesUrl(id))).text);
  await assign('admin', id, 'admin', '2027-08-09');
  r = await save(id, { ...form, assignee: uid('editor') });
  back = formOf(r.text);
  check('stale: a changed assignee is offered again, with the current date', r.status === 409 && back.assignee === uid('editor') && back.due === '2027-08-09', `${back.assignee} ${back.due}`);
  // ...even when two saves in a row are refused.
  await assign('admin', id, 'admin', '2027-08-11');
  r = await save(id, back);
  back = formOf(r.text);
  check('stale twice in a row: the choice is still offered, with the current date', r.status === 409 && back.assignee === uid('editor') && back.due === '2027-08-11', `${r.status} ${back.assignee} ${back.due}`);
  r = await save(id, back);
  check('...and the next save stores it', r.status === 303 && row(id).assignee_id === PEOPLE.editor.id && row(id).due_date === '2027-08-11', `${r.status} ${row(id).assignee_id} ${row(id).due_date}`);
  // 2. The chosen person stopped qualifying.
  id = draft({ section: 'youth', title: 'Synthetic refused person', assignee: 'editor' });
  form = formOf((await get('editor', notesUrl(id))).text);
  run("UPDATE users SET status = 'disabled' WHERE id = ?", PEOPLE.youth.id);
  r = await save(id, { ...form, assignee: uid('youth'), due: '2027-08-02' });
  back = formOf(r.text);
  check('unavailable person: the refused page selects the current assignee, not Nobody', r.status === 400 && back.assignee === uid('editor') && back.due === '2027-08-02', `${r.status} ${back.assignee}`);
  r = await save(id, back);
  check('unavailable person: saving again keeps the current assignee', r.status === 303 && row(id).assignee_id === PEOPLE.editor.id && row(id).due_date === '2027-08-02', `${r.status} ${row(id).assignee_id}`);
  run("UPDATE users SET status = 'active' WHERE id = ?", PEOPLE.youth.id);
  // 3. A stale "Keep X": someone replaced X meanwhile.
  id = draft({ title: 'Synthetic refused keep', assignee: 'writer2' });
  form = formOf((await get('editor', notesUrl(id))).text);
  check('keep: the page offers to keep someone who no longer fits', form.assignee === 'keep', form.assignee);
  await assign('admin', id, 'admin', '');
  r = await save(id, { ...form, due: '2027-08-03' });
  back = formOf(r.text);
  check('keep: the refused page selects the new assignee', r.status === 409 && back.assignee === uid('admin'), `${r.status} ${back.assignee}`);
  r = await save(id, back);
  check('keep: saving again leaves them assigned', r.status === 303 && row(id).assignee_id === PEOPLE.admin.id && row(id).due_date === '2027-08-03', `${row(id).assignee_id}`);
  // A field that is not sent keeps its value; an empty one that is sent clears it.
  id = draft({ assignee: 'writer', due: '2027-09-09' });
  r = await save(id, { op: 'assign', work_version: String(row(id).work_version), due: '2027-09-10' });
  check('a post without "assignee" keeps it', r.status === 303 && row(id).assignee_id === PEOPLE.writer.id && row(id).due_date === '2027-09-10');
  r = await save(id, { op: 'assign', work_version: String(row(id).work_version), assignee: uid('editor') });
  check('a post without "due" keeps it', r.status === 303 && row(id).assignee_id === PEOPLE.editor.id && row(id).due_date === '2027-09-10');
  r = await save(id, { op: 'assign', work_version: String(row(id).work_version), assignee: uid('editor'), due: '' });
  check('an empty "due" that was sent clears it', r.status === 303 && row(id).due_date === null);
  // Notes: who can read them, by where the draft came from.
  for (const [source, says, not] of [['editor', 'and the person who wrote it, can all read them', 'can’t read them'], ['form', 'Whoever sent it in can’t read them', 'person who wrote it'], ['agent', 'The AI agent can’t read them', 'person who wrote it'], ['studio', 'shared with editors who can open this draft', 'can’t read them']]) {
    const text = unesc((await get('editor', notesUrl(draft({ source, by: source === 'editor' ? 'writer' : null })))).text);
    check(`notes warning for a ${source} draft`, text.includes(says) && !text.includes(not) && text.includes('If the draft moves to another section'));
  }
  section('refused saves');
}

async function assigning() {
  const id = draft({ title: 'Synthetic assigning' });
  run("UPDATE drafts SET review_state = 'approved', review_version = updated_at, updated_by = ? WHERE id = ?", PEOPLE.editor.id, id);
  const before = content(id);
  let r = await assign('editor', id, 'writer', '2027-04-02');
  check('an Editor assigns a writer with a due date', r.status === 303 && row(id).assignee_id === PEOPLE.writer.id && row(id).due_date === '2027-04-02' && row(id).assigned_by === PEOPLE.editor.id && row(id).assigned_at > 0, `${r.status}`);
  check('...without touching the draft: version, last changer, approval, content, revisions', content(id) === before);
  r = await assign('admin', id, 'youth', '2027-04-03', 0);
  check('a stale page is refused (409), and nothing changes', r.status === 409 && row(id).assignee_id === PEOPLE.writer.id && unesc(r.text).includes('Someone else changed who is working'), `${r.status}`);
  check('...the choice made is still in the form', r.text.includes('value="2027-04-03"'));
  const v = row(id).work_version;
  const pair = await Promise.all([assign('editor', id, 'editor', '', v), assign('admin', id, 'admin', '', v)]);
  check('two people assigning at once: exactly one wins', pair.map((p) => p.status).sort().join() === '303,409', pair.map((p) => p.status).join());
  r = await assign('editor', id, 'youth');
  check('a section editor outside their section can’t be chosen', r.status === 400 && unesc(r.text).includes('can’t work on this draft'), `${r.status}`);
  for (const bad of ['999999', '-3', 'abc', '1 OR 1=1']) check(`assignee ${bad} is refused`, (await assign('editor', id, bad)).status === 400);
  for (const bad of ['2027-02-30', '2027-4-2', 'tomorrow', '1999-01-01', "2027-01-01'--"]) check(`due date ${bad} is refused`, (await req('editor', 'POST', notesUrl(id), { op: 'assign', work_version: String(row(id).work_version), assignee: '', due: bad })).status === 400 && content(id) === before);
  r = await assign('writer', id, 'writer');
  check('a Contributor can’t assign, even their own draft', r.status === 403, `${r.status}`);
  await assign('editor', id, 'writer', '2027-04-02');
  r = await get('writer', notesUrl(id));
  check('the assignee is told "Assigned to you" and offered Hand it back, not the picker', r.text.includes('Assigned to you') && r.text.includes('hand-back-form') && !r.text.includes('assign-form'));
  r = await req('writer', 'POST', notesUrl(id), { op: 'hand_back', work_version: String(row(id).work_version) });
  check('hand back clears the assignment and keeps the due date', r.status === 303 && row(id).assignee_id === null && row(id).due_date === '2027-04-02' && row(id).assigned_by === null);
  check('...and only their own', (await req('writer', 'POST', notesUrl(id), { op: 'hand_back', work_version: String(row(id).work_version) })).status === 403);
  const picker = await get('youth', notesUrl(draft({ by: 'youth', section: 'youth' })));
  const options = [...main(picker.text).matchAll(/<option value="\d+"[^>]*>([^<]*)/g)].map((m) => m[1].trim());
  check('the picker names people and roles, never addresses', options.includes('Yael Youthlead (Section editor)') && options.includes('Ellis Editor (Editor)') && !options.some((o) => o.includes('@')) && !/@synthetic\.invalid/.test(main(picker.text)), options.join(' / '));
  check('...and only people who can work on this draft (not another writer)', !options.some((o) => o.startsWith('Wren') || o.startsWith('Robin')), options.join(' / '));
  check('every assignment step is audited by id only', q("SELECT detail FROM audit_log WHERE target = ? AND action IN ('draft.assign', 'draft.unassign', 'draft.due')", `draft:${id}`).length >= 4 && !q('SELECT detail FROM audit_log').some((a) => /Wren|synthetic\.invalid/.test(a.detail ?? '')));

  // Studio publishes: a closed draft it republishes is cleared; an open draft it overwrites keeps its work information.
  const studio = () => fetch(BASE + '/api/publish', { method: 'POST', headers: { Authorization: 'Bearer made-up-publish-token-' + 'w'.repeat(24), 'Content-Type': 'application/json' }, body: JSON.stringify({ newsletter: { name: 'Synthetic', issueDate: '2026-10-01' }, stories: [{ ref: 'a', title: 'Synthetic studio story', section: 'news', area: 'conference', author: 'Synthetic Author', body: BODY }] }) });
  const first = await studio();
  const made = one("SELECT id, slug, status FROM drafts WHERE source = 'studio' ORDER BY id DESC LIMIT 1");
  check('Studio publishes a synthetic story', first.ok && made?.status === 'published', `${first.status} ${(await first.text()).slice(0, 200)}`);
  // A closed draft can still hold them (published by an older version after a rollback).
  run("UPDATE drafts SET assignee_id = ?, assigned_by = ?, assigned_at = 1, due_date = '2027-10-10' WHERE id = ?", PEOPLE.editor.id, PEOPLE.editor.id, made.id);
  check('Studio publishes it again', (await studio()).ok);
  check('...which clears the assignee and due date of the closed draft', row(made.id).assignee_id === null && row(made.id).due_date === null && row(made.id).assigned_by === null && row(made.id).work_version === 1, `${row(made.id).assignee_id} ${row(made.id).due_date}`);
  await req('editor', 'POST', '/api/admin/stories/edit', { slug: made.slug });
  await assign('editor', made.id, 'editor', '2027-10-11');
  check('a reopened draft can be assigned', row(made.id).status === 'in_review' && row(made.id).assignee_id === PEOPLE.editor.id, `${row(made.id).status} ${row(made.id).assignee_id}`);
  check('Studio publishes over the open draft', (await studio()).ok);
  check('...which stays open and keeps them', row(made.id).status === 'in_review' && row(made.id).assignee_id === PEOPLE.editor.id && row(made.id).due_date === '2027-10-11' && row(made.id).studio_overwrote_at !== null);

  // Needs a new owner.
  const cases = [
    ['disabled', () => run("UPDATE users SET status = 'disabled' WHERE id = ?", PEOPLE.youth.id), () => run("UPDATE users SET status = 'active' WHERE id = ?", PEOPLE.youth.id)],
    ['demoted to Contributor', () => run("UPDATE users SET access = 'contributor' WHERE id = ?", PEOPLE.youth.id), () => run("UPDATE users SET access = 'section' WHERE id = ?", PEOPLE.youth.id)],
    ['their section taken away', () => run("UPDATE user_sections SET section = 'kids' WHERE user_id = ?", PEOPLE.youth.id), () => run("UPDATE user_sections SET section = 'youth' WHERE user_id = ?", PEOPLE.youth.id)],
  ];
  const theirs = draft({ by: 'editor', section: 'youth', title: 'Synthetic needs owner' });
  await assign('editor', theirs, 'youth');
  for (const [name, breakIt, fix] of cases) {
    breakIt();
    const list = await get('editor', '/admin?kind=all&assigned=needs_owner');
    const page = await get('editor', notesUrl(theirs));
    check(`${name}: the draft shows "Needs a new owner" to people who may assign`, needsOwner(theirs) && list.text.includes('Synthetic needs owner') && main(list.text).includes('Needs a new owner (was Yael Youthlead)') && main(page.text).includes('Needs a new owner (was Yael Youthlead)') && (await get('editor', `/admin/drafts/${theirs}`)).text.includes('Needs a new owner'));
    check(`${name}: the assignment grants nothing`, name === 'disabled' || (await get('youth', `/admin/drafts/${theirs}`)).status === 404);
    r = await req('editor', 'POST', notesUrl(theirs), { op: 'assign', work_version: String(row(theirs).work_version), assignee: 'keep', due: '2027-05-05' });
    check(`${name}: the due date can change without losing the name`, r.status === 303 && row(theirs).assignee_id === PEOPLE.youth.id && row(theirs).due_date === '2027-05-05');
    await req('editor', 'POST', notesUrl(theirs), { op: 'assign', work_version: String(row(theirs).work_version), assignee: 'keep', due: '' });
    fix();
    check(`${name}: restored, it fits again`, !needsOwner(theirs));
  }
  run("UPDATE drafts SET section = 'news' WHERE id = ?", theirs);
  check('a draft moved out of their section needs a new owner', needsOwner(theirs));
  const waiting = draft({ assignee: 'writer', review: 'submitted' });
  check('a writer’s own draft waiting for review keeps them', !needsOwner(waiting) && (await assign('editor', waiting, 'writer')).status === 303);
  const fresh = draft({ review: 'submitted' });
  check('...and can be assigned to them', (await assign('editor', fresh, 'writer')).status === 303);
  const sched = draft({ publishAt: Date.now() + 9e7, assignee: 'writer' });
  check('a scheduled writer’s draft is read only for them, so it needs a new owner', needsOwner(sched));

  // Closing clears the work information.
  for (const [name, action] of [['publishing', 'publish'], ['rejecting', 'reject']]) {
    const d = draft({ assignee: 'writer', due: '2027-01-01' });
    const res = await req('editor', 'POST', `/api/admin/drafts/${d}/${action}`, { version: String(row(d).updated_at) });
    check(`${name} clears the assignee and due date`, row(d).status !== 'in_review' && row(d).assignee_id === null && row(d).due_date === null && row(d).work_version === 1, `${res.loc}`);
    check(`...and nothing can be assigned afterwards`, (await assign('editor', d, 'editor')).status === 423 && row(d).assignee_id === null);
  }
  section('assigning');
}

// ================= (3c) notes =================
const EVIL = '<script>alert(1)</script> **bold** [link](javascript:alert(2)) https://example.invalid/x & "q"';
async function notes() {
  const id = draft({ title: 'Synthetic notes' });
  run("UPDATE drafts SET review_state = 'approved', review_version = updated_at WHERE id = ?", id);
  const before = content(id);
  let r = await note('writer', id, `Line one\r\nLine two\u0007\n${EVIL}`);
  const stored = one('SELECT * FROM draft_notes WHERE draft_id = ?', id);
  check('a writer adds a note: line breaks kept, control characters gone', r.status === 303 && r.loc.endsWith('#notes') && stored.body === `Line one\nLine two\n${EVIL}`, JSON.stringify(stored?.body));
  check('...without touching the draft', content(id) === before && row(id).work_version === 0);
  r = await get('editor', notesUrl(id));
  check('it is shown escaped, with author and Central time, and no link or Markdown', r.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && !r.text.includes('<script>alert(1)') && r.text.includes('**bold**') && !r.text.includes('href="javascript') && !r.text.includes('href="https://example.invalid/x') && r.text.includes('Wren Writer') && /<time[^>]*>[^<]*(CDT|CST|Central)/.test(r.text));
  check('the page says who can read notes', unesc(r.text).includes('These notes are shared. Editors who can open this draft, and the person who wrote it, can all read them.'));
  check('...and that they move with the draft', unesc(r.text).includes('If the draft moves to another section'));
  for (const [name, text] of [['empty', '   \r\n '], ['too long', 'x'.repeat(2001)]]) {
    r = await note('writer', id, text);
    check(`${name} is refused and nothing is added`, r.status === 400 && one('SELECT COUNT(*) n FROM draft_notes WHERE draft_id = ?', id).n === 1, `${r.status}`);
    if (name === 'too long') check('...and what was typed is still in the box', r.text.includes('x'.repeat(2001)));
  }
  check('2,000 characters are fine', (await note('editor', id, 'y'.repeat(2000))).status === 303);
  const mine = one('SELECT id FROM draft_notes WHERE draft_id = ? AND author_id = ?', id, PEOPLE.writer.id).id;
  const theirs = one('SELECT id FROM draft_notes WHERE draft_id = ? AND author_id = ?', id, PEOPLE.editor.id).id;
  const del = (who, noteId, draftId = id) => req(who, 'POST', notesUrl(draftId), { op: 'delete_note', note_id: String(noteId) });
  check('only the author or an administrator may delete: a writer can’t delete the editor’s', (await del('writer', theirs)).status === 403);
  check('...an Editor can’t delete the writer’s', (await del('editor', mine)).status === 403);
  const elsewhere = draft({});
  check('a note can’t be deleted through another draft', (await del('writer', mine, elsewhere)).status === 400 && !!one('SELECT 1 x FROM draft_notes WHERE id = ?', mine));
  check('delete asks to confirm', (await get('writer', notesUrl(id))).text.includes('Yes, delete the note'));
  check('the author deletes their own', (await del('writer', mine)).status === 303 && !one('SELECT 1 x FROM draft_notes WHERE id = ?', mine));
  check('an administrator deletes anyone’s', (await del('admin', theirs)).status === 303);
  check('deleting twice says it is gone', (await del('admin', theirs)).status === 400);
  const audits = q("SELECT action, detail FROM audit_log WHERE target = ? AND action LIKE 'draft.note%'", `draft:${id}`);
  check('notes are audited by id, never their text', audits.length === 4 && audits.every((a) => /^\{"note":\d+\}$/.test(a.detail)), JSON.stringify(audits));

  for (let i = 0; i < 199; i++) run("INSERT INTO draft_notes (draft_id, author_id, body, created_at) VALUES (?, ?, 'Synthetic', ?)", id, PEOPLE.editor.id, i);
  const last = await Promise.all([note('writer', id, 'race one'), note('editor', id, 'race two')]);
  check('at most 200 notes, also when two arrive together', one('SELECT COUNT(*) n FROM draft_notes WHERE draft_id = ?', id).n === 200 && last.map((x) => x.status).sort().join() === '303,400', last.map((x) => x.status).join());
  run('DELETE FROM draft_notes WHERE draft_id = ?', id);

  // The request-changes note shows in the same timeline.
  const back = draft({ review: 'changes' });
  run("UPDATE drafts SET review_note = 'Synthetic please shorten', review_note_by = ?, review_note_at = ? WHERE id = ?", PEOPLE.editor.id, Date.now(), back);
  r = await get('writer', notesUrl(back));
  check('the request-changes note is in the thread, marked, with no delete button', r.text.includes('Synthetic please shorten') && r.text.includes('Changes requested') && !r.text.includes('delete_note'));

  // Closed drafts: read, not add.
  const closed = draft({ status: 'rejected' });
  run("INSERT INTO draft_notes (draft_id, author_id, body, created_at) VALUES (?, ?, 'Synthetic kept note', 1)", closed, PEOPLE.writer.id);
  r = await get('writer', notesUrl(closed));
  check('a closed draft’s notes can be read but not added to', r.text.includes('Synthetic kept note') && !r.text.includes('note-form') && r.text.includes('no more notes can be added'));
  r = await note('writer', closed, 'Synthetic typed on a stale page');
  check('a stale page is refused and hands back what was typed', r.status === 423 && r.text.includes('Synthetic typed on a stale page') && one('SELECT COUNT(*) n FROM draft_notes WHERE draft_id = ?', closed).n === 1);
  const lost = draft({ by: 'editor' });
  r = await note('writer', lost, 'Synthetic kept words');
  check('no access any more: not saved, not found, and the words are given back', r.status === 404 && r.text.includes('Synthetic kept words') && !r.text.includes('Synthetic draft '));
  check('a cross-site post is refused', (await fetch(BASE + notesUrl(id), { method: 'POST', redirect: 'manual', headers: { Cookie: `__Host-imc_session=${PEOPLE.editor.token}`, Origin: 'https://evil.invalid', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'op=note&note=x' })).status === 403);
  section('notes');
}

// ================= (3d) none of it leaves the dashboard =================
async function privacy() {
  const marker = 'notemarker7f3q';
  const id = draft({ by: 'editor', title: 'Synthetic privacy story', assignee: 'writer2', due: '2029-12-31' });
  await note('editor', id, marker);
  const version = row(id).updated_at;
  const published = await req('editor', 'POST', `/api/admin/drafts/${id}/publish`, { version: String(version) });
  check('publish with a note on the draft', published.loc.includes('n=published'), published.loc);
  const slug = row(id).slug;
  const bodies = [];
  for (const url of ['/', `/stories/${slug}/`, '/news/', '/stories.json', '/rss.xml', `/api/search?q=${marker}`, '/api/search?q=privacy']) bodies.push([url, await (await fetch(BASE + url)).text()]);
  bodies.push(['studio stories', await (await fetch(BASE + '/api/stories', { headers: { Authorization: 'Bearer made-up-publish-token-' + 'w'.repeat(24) } })).text()]);
  bodies.push(['agent sections', await (await fetch(BASE + '/api/agent/sections', { headers: { Authorization: 'Bearer made-up-agent-token-' + 'w'.repeat(24) } })).text()]);
  const agentUrl = 'https://example.invalid/my-work-post';
  const headers = { Authorization: 'Bearer made-up-agent-token-' + 'w'.repeat(24), 'Content-Type': 'application/json' };
  const made = await (await fetch(BASE + '/api/agent/stories', { method: 'POST', headers, body: JSON.stringify({ title: 'Synthetic agent story', body: BODY, section: 'news', sourceUrl: agentUrl }) })).json();
  const agentId = q("SELECT id FROM drafts WHERE source = 'agent'").at(-1).id;
  await note('editor', agentId, marker);
  await assign('editor', agentId, 'editor', '2029-12-30');
  bodies.push(['agent read', await (await fetch(`${BASE}/api/agent/stories?sourceUrl=${encodeURIComponent(agentUrl)}`, { headers })).text()]);
  bodies.push(['revisions', (await get('editor', `/api/admin/drafts/${agentId}/revisions`)).text]);
  check('the responses are real', !!made && bodies.find(([u]) => u === '/stories.json')[1].includes('Synthetic privacy story') && bodies.at(-2)[1].includes('Synthetic agent story'), JSON.stringify(made).slice(0, 200));
  // The search response echoes the words that were asked for, so only there the marker may appear (as the query).
  for (const [url, text] of bodies) {
    const seen = url.includes(marker) ? text.replace(new RegExp(`"(q|query)":"${marker}"`, 'g'), '') : text;
    check(`no note, assignee or due date in ${url}`, !seen.includes(marker) && !/2029-12-3[01]|Robin Secondwriter|"assignee|"dueDate|draft_notes/.test(seen));
  }
  check('no note text in the server’s output or the audit log', !logs.join('').includes(marker) && !q('SELECT detail, target FROM audit_log').some((a) => `${a.detail}${a.target}`.includes(marker)));
  check('...nor in any stored revision or story row', !JSON.stringify([q('SELECT payload FROM draft_revisions'), q('SELECT * FROM stories')]).includes(marker));
  section('privacy');
}

// ================= (3e) lists and My work =================
const ids = (text) => [...new Set([...main(text).matchAll(/class="adm-title" href="\/admin\/drafts\/(\d+)"/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
const group = (text, key) => { const m = new RegExp(`data-group="${key}"[\\s\\S]*?</section>`).exec(text); return m ? [...m[0].matchAll(/href="\/admin\/drafts\/(\d+)"/g)].map((x) => Number(x[1])) : null; };
const sorted = (list) => [...list].sort((a, b) => a - b);

let listAt;
async function lists() {
  run('DELETE FROM drafts');
  const yesterday = chicagoDay(Date.now() - 86400000 * 2), later = chicagoDay(Date.now() + 86400000 * 30);
  const D = {
    // writer's
    wChanges: draft({ review: 'changes', title: 'W changes' }),
    wAssignedChanges: draft({ review: 'changes', assignee: 'writer', title: 'W changes assigned' }),
    wAssigned: draft({ assignee: 'writer', due: yesterday, title: 'W assigned overdue' }),
    wMine: draft({ due: later, title: 'W mine' }),
    wSubmitted: draft({ review: 'submitted', title: 'W submitted' }),
    // youth's section and elsewhere
    ySubmitted: draft({ by: null, source: 'form', section: 'youth', title: 'Y form submitted' }),
    newsSubmitted: draft({ by: null, source: 'form', section: 'news', title: 'News form submitted' }),
    eOwnSubmitted: draft({ by: 'editor', review: 'submitted', title: 'E own submitted' }),
    eOwn: draft({ by: 'editor', title: 'E own' }),
    eAssigned: draft({ by: null, source: 'form', section: 'youth', assignee: 'editor', due: later, title: 'E assigned form' }),
    yAssignedNews: draft({ by: 'editor', assignee: 'youth', title: 'Assigned to youth outside' }),
    otherWriter: draft({ by: 'writer2', title: 'SECRETOTHERWRITER', assignee: 'writer2', due: yesterday }),
  };
  const view = async (who) => (await get(who, '/admin/my-work')).text;
  const list = async (who, query) => ids((await get(who, `/admin?kind=all&${query}`)).text);
  let page = await view('writer');
  check('writer: changes requested first (own, assigned or not), soonest due first', sorted(group(page, 'changes')).join() === sorted([D.wChanges, D.wAssignedChanges]).join(), String(group(page, 'changes')));
  check('writer: assigned to me', group(page, 'assigned').join() === String(D.wAssigned), String(group(page, 'assigned')));
  check('writer: no review group', group(page, 'review') === null);
  check('writer: my drafts are the rest of their own, each once', sorted(group(page, 'mine')).join() === sorted([D.wMine, D.wSubmitted]).join(), String(group(page, 'mine')));
  check('writer: nothing of anyone else', !page.includes('SECRETOTHERWRITER') && !page.includes('News form'));
  check('writer: overdue is said in words', new RegExp(`/admin/drafts/${D.wAssigned}"[\\s\\S]*?>Overdue<`).test(page));
  check('writer: the badge is changes plus assigned (3)', /href="\/admin\/my-work"[\s\S]{0,900}?class="nav-count"[^>]*><span aria-hidden="true">3</.test(page));
  check('groups come in order', ['changes', 'assigned', 'mine'].map((g) => page.indexOf(`data-group="${g}"`)).every((n, i, a) => n > 0 && (!i || n > a[i - 1])));
  page = await view('youth');
  check('section editor: review is submitted drafts in their section only', sorted(group(page, 'review')).join() === sorted([D.ySubmitted, D.eAssigned]).join(), String(group(page, 'review')));
  check('section editor: an assignment outside their section shows nothing and counts nothing', group(page, 'assigned').length === 0 && !page.includes('Assigned to youth outside') && !page.includes('class="nav-count"><span aria-hidden="true">1'));
  page = await view('editor');
  check('Editor: review holds others’ submitted drafts, not their own', sorted(group(page, 'review')).join() === sorted([D.wSubmitted, D.ySubmitted, D.newsSubmitted]).join(), String(group(page, 'review')));
  check('Editor: assigned, then their own', group(page, 'assigned').join() === String(D.eAssigned) && sorted(group(page, 'mine')).join() === sorted([D.eOwnSubmitted, D.eOwn, D.yAssignedNews]).join(), `${group(page, 'assigned')} / ${group(page, 'mine')}`);
  // See all, capped at 10.
  const many = [];
  for (let i = 0; i < 14; i++) many.push(draft({ by: 'writer2', title: `Synthetic many ${i}` }));
  page = await view('writer2');
  check('a group shows 10 and links to all 14 (the assigned one is not repeated there)', !group(page, 'mine').includes(D.otherWriter) && group(page, 'mine').length === 10 && page.includes('See all 14') && unesc(page).includes('/admin?kind=all&work=mine&sort=due'), String(group(page, 'mine')?.length));
  const all = await get('writer2', '/admin?kind=all&work=mine&sort=due');
  check('...which lists exactly them', ids(all.text).length === 14 && main(all.text).includes('My work: My drafts'), String(ids(all.text).length));
  run(`DELETE FROM drafts WHERE id IN (${many.join()})`);
  for (const [who, key] of [['writer', 'changes'], ['writer', 'assigned'], ['editor', 'review'], ['youth', 'review'], ['editor', 'mine']]) {
    check(`${who}: the "${key}" list matches My work`, ids((await get(who, `/admin?kind=all&work=${key}`)).text).join() === sorted(group(await view(who), key)).join());
  }
  // L1: scheduled drafts are not waiting for review; one whose schedule gave up is again.
  const stopped = draft({ by: null, source: 'form', title: 'Synthetic schedule' });
  run('UPDATE drafts SET publish_at = ?, publish_at_by = ?, publish_fail_count = 0 WHERE id = ?', Date.now() + 86400000, PEOPLE.editor.id, stopped);
  check('a scheduled draft stays out of "Waiting for my review"', !group(await view('editor'), 'review').includes(stopped) && !(await list('editor', 'work=review')).includes(stopped));
  run("UPDATE drafts SET publish_at = 1, publish_fail_count = 2, publish_error = 'publish_failed' WHERE id = ?", stopped);
  check('...also while it is still being retried', !group(await view('editor'), 'review').includes(stopped));
  run('UPDATE drafts SET publish_fail_count = 3 WHERE id = ?', stopped);
  page = await view('editor');
  check('a schedule that stopped after 3 failures is back in it, and says so', group(page, 'review').includes(stopped) && (await list('editor', 'work=review')).includes(stopped) && page.includes('Schedule stopped'));
  run('DELETE FROM drafts WHERE id = ?', stopped);
  // The LIST filter (not just the function) turns over at Chicago midnight, in daylight and standard time.
  const night = draft({ by: 'editor', due: '2027-03-14', title: 'Synthetic midnight' });
  const winter = draft({ by: 'editor', due: '2027-01-09', title: 'Synthetic winter midnight' });
  for (const [id, before, after] of [[night, '2027-03-15T04:59:00Z', '2027-03-15T05:00:00Z'], [winter, '2027-01-10T05:59:00Z', '2027-01-10T06:00:00Z']]) {
    const at = (iso) => listAt(Date.parse(iso)).includes(id);
    check(`the overdue list leaves out a draft until Chicago midnight (${after})`, !at(before) && at(after), `${at(before)} ${at(after)}`);
  }
  run('DELETE FROM drafts WHERE id IN (?, ?)', night, winter);
  check('empty groups say what next', (await view('admin')).includes('Nothing is assigned to you.') && (await view('admin')).includes('You have no drafts of your own'));
  person('fresh', 'editor', 'contributor');
  page = await view('fresh');
  check('a new person sees a friendly empty page with New story', page.includes('You’re all caught up') && page.includes('New story') && !page.includes('class="nav-count"'));

  // Filters on the lists.
  check('assigned=me', (await list('writer', 'assigned=me')).join() === sorted([D.wAssigned, D.wAssignedChanges]).join());
  check('assigned=nobody is scoped to what they may see', (await list('writer', 'assigned=nobody')).join() === sorted([D.wChanges, D.wMine, D.wSubmitted]).join());
  check('assigned=<person> for an Editor', (await list('editor', `assigned=${PEOPLE.writer2.id}`)).join() === String(D.otherWriter));
  check('overdue=yes, by the Chicago day', (await list('editor', 'overdue=yes')).join() === sorted([D.wAssigned, D.otherWriter]).join());
  check('overdue stays scoped', (await list('writer', 'overdue=yes')).join() === String(D.wAssigned));
  const scopedByYouth = await list('youth', `assigned=${PEOPLE.youth.id}`);
  check('a section editor’s person filter covers only drafts they may assign', scopedByYouth.length === 0, String(scopedByYouth));
  // Their own draft outside their section, which they can open but not assign: the person filter must not reach it.
  const outside = draft({ by: 'youth', section: 'news', assignee: 'writer2', title: 'Youth own outside' });
  for (const value of [String(PEOPLE.writer2.id), 'needs_owner']) {
    const got = await get('youth', `/admin?kind=all&assigned=${value}`);
    check(`section editor assigned=${value === 'needs_owner' ? value : 'person'}: not their draft outside their section, and no name`, !ids(got.text).includes(outside) && !main(got.text).includes('Robin'), String(ids(got.text)));
  }
  check('...though they can open it and see it without the name', ids((await get('youth', '/admin?kind=all')).text).includes(outside) && !main((await get('youth', notesUrl(outside))).text).includes('Robin'));
  run('DELETE FROM drafts WHERE id = ?', outside);
  run("UPDATE drafts SET assignee_id = ? WHERE id = ?", PEOPLE.writer2.id, D.wMine);
  for (const value of [String(PEOPLE.writer2.id), 'needs_owner']) {
    const got = await get('writer', `/admin?kind=all&assigned=${value}`);
    check(`a Contributor's assigned=${value === 'needs_owner' ? value : 'person'} filter is ignored and names nobody`, ids(got.text).length === 5 && !got.text.includes('Robin') && !got.text.includes('Needs a new owner'), String(ids(got.text)));
  }
  run('UPDATE drafts SET assignee_id = NULL WHERE id = ?', D.wMine);
  for (const bad of ['assigned=1%20OR%201=1', 'assigned=%27', 'overdue=1', 'work=all', 'work=mine%27']) check(`${bad} is ignored`, (await list('writer', bad)).length === 5);
  const filtered = await get('editor', '/admin?kind=all&assigned=me&overdue=yes&work=assigned');
  check('the bulk back address keeps the new filters', unesc(filtered.text).includes('Assigned to me') && filtered.text.includes('No drafts match'));
  const bulk = await req('editor', 'POST', '/admin/bulk', { action: 'edit', back: '/admin?kind=all&assigned=me&overdue=yes&work=assigned&evil=1', id: String(D.eAssigned), [`v_${D.eAssigned}`]: String(row(D.eAssigned).updated_at) });
  check('...rebuilt through the bulk pages, unknown parts dropped', unesc(bulk.text).includes('/admin?kind=all&assigned=me&overdue=yes&work=assigned') && !bulk.text.includes('evil'), String(bulk.status));
  const inbox = await get('editor', '/admin?kind=all');
  check('the list shows who and when, and Overdue in words', main(inbox.text).includes('Assigned to Wren Writer') && main(inbox.text).includes('Due ') && main(inbox.text).includes('>Overdue<'));
  section('lists and My work');
}

/** The app's own list function with an injected clock, loaded through Vite over the same database. */
async function clockedList() {
  const before = process.env.DATA_DIR;
  process.env.DATA_DIR = scratch;
  const { createServer } = await import('vite');
  const vite = await createServer({ configFile: false, root: ROOT, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true } });
  const D = await vite.ssrLoadModule('/src/lib/drafts.ts');
  (await vite.ssrLoadModule('/src/lib/db/index.ts')).getDb();
  if (before === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = before;
  listAt = (now) => D.listDraftsPage({ kind: 'all', overdue: 'yes', perPage: 100 }, 'all', null, now).items.map((d) => d.id);
  return vite;
}

// ================= (3f) where sign-in lands =================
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
const PASSWORD = 'synthetic-pass-phrase-180';
const cookieOf = (res) => res.cookies.map((c) => c.split(';')[0]).find((c) => c.startsWith('__Host-imc_session=') && !c.endsWith('='));
async function signIn() {
  const hash = await hashPassword(PASSWORD);
  const form = async (url, cookie, fields) => {
    const res = await fetch(BASE + url, { method: fields ? 'POST' : 'GET', redirect: 'manual', headers: { Origin: BASE, ...(cookie ? { Cookie: cookie } : {}), ...(fields ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: fields ? new URLSearchParams(fields) : undefined });
    return { status: res.status, loc: res.headers.get('location') ?? '', text: await res.text(), cookies: res.headers.getSetCookie() };
  };
  for (const [name, role, access, sections, home] of [['pwwriter', 'editor', 'contributor', [], '/admin/my-work'], ['pwsection', 'editor', 'section', ['youth'], '/admin'], ['pweditor', 'editor', 'full', [], '/admin'], ['pwadmin', 'admin', 'full', [], '/admin']]) {
    person(name, role, access, sections, { session: false });
    run('INSERT INTO password_credentials (user_id, hash, updated_at) VALUES (?, ?, ?)', PEOPLE[name].id, hash, Date.now());
    let r = await form('/admin/login', '', { email: `${name}@synthetic.invalid`, password: PASSWORD });
    let cookie = cookieOf(r);
    r = await form('/admin/2fa/setup', cookie);
    const secret = /([A-Z2-7]{4}(?: [A-Z2-7]{1,4}){5,})/.exec(r.text)?.[1];
    r = await form('/admin/2fa/setup', cookie, { code: totp(secret) });
    cookie = cookieOf(r);
    check(`${name}: after enrolment, Continue goes to ${home}`, r.text.includes(`href="${home}">I`), /href="([^"]*)">I’ve saved/.exec(r.text)?.[1]);
    for (const url of ['/admin/login', '/admin/2fa', '/admin/oauth/google']) {
      r = await form(url, cookie);
      check(`${name}: signed in, ${url} goes to ${home}`, [302, 303].includes(r.status) && r.loc === home, `${r.status} ${r.loc}`);
    }
    check(`${name}: the start page answers, with no further redirect`, (await form(home, cookie)).status === 200);
    for (const url of ['/admin', '/admin/announcements', '/admin/account']) check(`${name}: a link to ${url} still opens it`, (await form(url, cookie)).status === 200);
    // Password then code.
    run('UPDATE totp_credentials SET last_used_step = 0 WHERE user_id = ?', PEOPLE[name].id);
    r = await form('/admin/login?next=https://evil.invalid', '', { email: `${name}@synthetic.invalid`, password: PASSWORD, next: 'https://evil.invalid' });
    cookie = cookieOf(r);
    check(`${name}: password goes to the second step`, r.loc === '/admin/2fa', r.loc);
    r = await form('/admin/2fa?next=//evil.invalid', cookie, { code: totp(secret), next: '//evil.invalid' });
    check(`${name}: password and code land on ${home}, never an address from the request`, r.status === 303 && r.loc === home, `${r.status} ${r.loc}`);
  }
  section('sign-in');
}

// ================= (4) browser =================
async function browserChecks() {
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'));
  const { chromium } = require('playwright');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  run('DELETE FROM drafts');
  const day = (n) => chicagoDay(Date.now() + 86400000 * n);
  const main1 = draft({ review: 'changes', title: 'Spring work day at the church', assignee: 'writer', due: day(-3) });
  run("UPDATE drafts SET review_note = 'Please add when the work day starts, and who to ask about tools.', review_note_by = ?, review_note_at = ? WHERE id = ?", PEOPLE.editor.id, Date.now() - 3600000, main1);
  draft({ assignee: 'writer', title: 'Food pantry volunteers wanted', due: day(5) });
  draft({ title: 'Pathfinder fair recap' });
  draft({ by: null, source: 'form', section: 'youth', title: 'Youth rally weekend' });
  draft({ by: 'editor', section: 'youth', title: 'Summer camp dates', assignee: 'youth', due: day(-1) });
  const gone = draft({ by: 'editor', title: 'Constituency session summary', assignee: 'writer2', due: day(2) });
  draft({ by: 'youth', section: 'youth', title: 'Bible bowl results', review: 'submitted' });
  await note('editor', main1, 'I can help with photos. Can you ask the deacons about the start time?');
  await note('writer', main1, 'Yes. I will ask on Sabbath and add it.');
  run("UPDATE users SET status = 'disabled' WHERE id = ?", PEOPLE.writer2.id);
  person('empty', 'editor', 'contributor');

  const errors = [];
  async function open(who, url, width, { js = true } = {}) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: js, bypassCSP: true });
    await ctx.addCookies([{ name: '__Host-imc_session', value: PEOPLE[who].token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(BASE + url, { waitUntil: 'networkidle' });
    return page;
  }
  const PAGES = [
    ['mywork-contributor', 'writer', '/admin/my-work'], ['mywork-section', 'youth', '/admin/my-work'], ['mywork-editor', 'editor', '/admin/my-work'], ['mywork-empty', 'empty', '/admin/my-work'],
    ['notes-contributor', 'writer', notesUrl(main1)], ['assign-editor', 'editor', notesUrl(gone)], ['editor-strip', 'editor', `/admin/drafts/${gone}`], ['editor-strip-writer', 'writer', `/admin/drafts/${main1}`],
    ['list-filtered', 'editor', '/admin?kind=all&sort=due'], ['list-overdue', 'editor', '/admin?kind=all&overdue=yes'],
  ];
  for (const [name, who, url] of PAGES) for (const width of [390, 1280]) {
    const page = await open(who, url, width);
    if (name === 'list-filtered' && width === 390) await page.evaluate(() => document.querySelector('.adm-summary')?.scrollIntoView());
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: true });
    check(`no sideways scroll: ${name} at ${width}`, await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    const small = await page.evaluate(() => [...document.querySelectorAll('.wk a, .wk button, .wk summary, .wk select, .wk input:not([type=hidden]), .wk textarea, .mw-group a, .ed-work a, #draft-filters select')]
      .filter((e) => e.offsetParent !== null).map((e) => [e.textContent.trim().slice(0, 30) || e.getAttribute('name'), Math.round(e.getBoundingClientRect().height)]).filter(([, h]) => h < 44));
    check(`44px targets: ${name} at ${width}`, small.length === 0, JSON.stringify(small.slice(0, 5)));
    if (process.env.AXE_JS) {
      await page.addScriptTag({ path: process.env.AXE_JS });
      const found = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`));
      check(`axe: ${name} at ${width}`, found.length === 0, found.join(' | '));
    }
    await page.context().close();
  }
  check('no script errors', errors.length === 0, errors.join(' | '));

  // Without JavaScript.
  let page = await open('editor', notesUrl(gone), 390, { js: false });
  await page.selectOption('select[name=assignee]', String(PEOPLE.writer.id) === 'never' ? '' : String(PEOPLE.editor.id));
  await page.fill('input[name=due]', day(9));
  await Promise.all([page.waitForNavigation(), page.click('#assign-form button[type=submit]')]);
  check('no JavaScript: assign and set a due date', row(gone).assignee_id === PEOPLE.editor.id && row(gone).due_date === day(9) && (await page.textContent('[role=status]')).includes('Saved.'));
  await page.fill('textarea[name=note]', 'Added without JavaScript.\nSecond line.');
  await Promise.all([page.waitForNavigation(), page.click('#note-form button[type=submit]')]);
  check('no JavaScript: add a note, line break shown', (await page.locator('.wk-body').last().innerText()) === 'Added without JavaScript.\nSecond line.');
  await page.locator('.wk-delete summary').last().click();
  await Promise.all([page.waitForNavigation(), page.locator('.wk-delete button').last().click()]);
  check('no JavaScript: delete it after confirming', one('SELECT COUNT(*) n FROM draft_notes WHERE draft_id = ?', gone).n === 0);
  await page.context().close();

  // Keyboard only: editor strip -> notes page -> add a note.
  page = await open('writer', `/admin/drafts/${main1}`, 1280);
  await page.focus('#notes-link');
  await Promise.all([page.waitForNavigation(), page.keyboard.press('Enter')]);
  await page.focus('textarea[name=note]');
  await page.keyboard.type('Typed with the keyboard.');
  await page.keyboard.press('Tab');
  await Promise.all([page.waitForNavigation(), page.keyboard.press('Enter')]);
  check('keyboard: open the notes and add one', !!one("SELECT 1 x FROM draft_notes WHERE draft_id = ? AND body = 'Typed with the keyboard.'", main1));
  await page.context().close();

  // A passkey enrolment and passkey sign-in (virtual authenticator) land on My work.
  person('keywriter', 'editor', 'contributor', [], { session: false });
  run('INSERT INTO password_credentials (user_id, hash, updated_at) VALUES (?, ?, ?)', PEOPLE.keywriter.id, await hashPassword(PASSWORD), Date.now());
  const ctx = await browser.newContext();
  page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(`${BASE}/admin/login`);
  await page.fill('#email', 'keywriter@synthetic.invalid');
  await page.fill('#password', PASSWORD);
  await Promise.all([page.waitForURL('**/admin/2fa/setup'), page.click('form button[type=submit] >> nth=0')]);
  await Promise.all([page.waitForNavigation(), page.click('button[data-passkey="register"]')]);
  await Promise.all([page.waitForURL('**/admin/my-work'), page.click('text=I’ve saved them, continue')]);
  check('passkey enrolment continues to My work', page.url().endsWith('/admin/my-work'));
  await ctx.clearCookies();
  await page.goto(`${BASE}/admin/login`);
  await Promise.all([page.waitForURL('**/admin/my-work'), page.click('button[data-passkey="login"]')]);
  check('passkey sign-in lands on My work', page.url().endsWith('/admin/my-work'));
  await ctx.close();
  section('browser');
}

// ================= (5) roll back and forward =================
async function rollback() {
  const keep = () => JSON.stringify([q('SELECT * FROM draft_notes ORDER BY id'), q('SELECT id, assignee_id, due_date, work_version FROM drafts ORDER BY id')]);
  const id = draft({ assignee: 'writer', due: '2027-06-01', title: 'Synthetic rollback' });
  await note('editor', id, 'Synthetic before rollback');
  const before = keep();
  db.close();
  await stopServer();
  check('the earlier version starts on the newer database', await startServer(process.env.OLD_ROOT));
  db = openDatabase(scratch);
  let r = await get('writer', `/admin/drafts/${id}`);
  check('rollback: the draft opens, with no notes or assignment shown', r.status === 200 && !r.text.includes('Synthetic before rollback') && !r.text.includes('draft-work'), String(r.status));
  check('rollback: the lists and the public site work', (await get('editor', '/admin?kind=all')).status === 200 && (await fetch(BASE + '/')).status === 200);
  check('rollback: My work does not exist there', (await get('editor', '/admin/my-work')).status === 404);
  check('rollback: it leaves the new columns and notes alone', keep() === before);
  const published = draft({ by: 'editor' });
  run("UPDATE drafts SET assignee_id = ?, due_date = '2027-06-02' WHERE id = ?", PEOPLE.writer.id, published);
  r = await req('editor', 'POST', `/api/admin/drafts/${published}/publish`, { version: String(row(published).updated_at) });
  check('rollback: publishing still works', r.loc.includes('n=published'), r.loc);
  db.close();
  await stopServer();
  check('forward again', await startServer());
  db = openDatabase(scratch);
  r = await get('writer', notesUrl(id));
  check('forward: the note, assignee and due date are there again', r.text.includes('Synthetic before rollback') && r.text.includes('Assigned to you') && r.text.includes('Jun 1, 2027'));
  check('forward: what was published meanwhile is closed, so it is neither overdue nor needs an owner', !needsOwner(published) && !(await get('editor', '/admin?kind=all&overdue=yes')).text.includes(`/admin/drafts/${published}"`));
  section('rollback');
}

try {
  pure();
  migration();
  db = openDatabase(scratch);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  run("INSERT INTO app_state (key, value, updated_at) VALUES ('git_adopted_at', ?, ?)", String(Date.now()), Date.now());
  person('admin', 'admin', 'full');
  person('editor', 'editor', 'full');
  person('youth', 'editor', 'section', ['youth']);
  person('writer', 'editor', 'contributor');
  person('writer2', 'editor', 'contributor');
  parity();
  check('built server starts', await startServer());
  db.exec('PRAGMA busy_timeout = 5000');
  section('pure, migration, parity');
  await assigning();
  await refusedThenSaved();
  await notes();
  await privacy();
  vite = await clockedList();
  await lists();
  await signIn();
  await browserChecks();
  if (process.env.OLD_ROOT) await rollback();
} catch (err) {
  fails++;
  console.log('FAIL  test crashed', err);
} finally {
  if (browser) await browser.close();
  await vite?.close();
  server?.kill();
  try { db?.close(); } catch { /* already closed */ }
  if (fails && process.env.VERBOSE) console.log(logs.join('').slice(-4000));
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
