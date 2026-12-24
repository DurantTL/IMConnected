#!/usr/bin/env node
// Issue #179, review workflow end to end against the BUILT server: the public form, the agent and the dashboard starting
// steps; submit, withdraw, request changes and approve as plain posts and in a browser (keyboard, without JavaScript,
// axe, 390 and 1280px); stale versions; forged requests; the lists, filter and "back"; audit entries; unreadable drafts.
// The rules themselves are in scripts/test-review-rule.mjs and the role matrix in scripts/test-permissions.mjs.
// Throwaway DATA_DIR, synthetic data only, no network.
//   npm run build
//   node scripts/test-review-workflow.mjs          # from the repo root; PORT (default 4631)
// SHOTS=<folder> saves screenshots. PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1, AXE_JS as in the other tests.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 4631);
const BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-review-flow-'));
const SHOTS = process.env.SHOTS || '';
const AGENT = 'made-up-agent-token-' + 'r'.repeat(24);
let fails = 0, passes = 0, server, db, browser;
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100); } return false; }
const sha = (v) => createHash('sha256').update(v).digest('hex');
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const PEOPLE = {};
const BODY = 'Synthetic body text for a review workflow story. It is long enough for the public form, which asks for two hundred characters, and says nothing about any real person, church or event. It only exists for this test.';

function setup() {
  db = openDatabase(scratch);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  const now = Date.now();
  for (const [key, name, role, access] of [['writer', 'Synthetic Writer', 'editor', 'contributor'], ['editor', 'Synthetic Editor', 'editor', 'full'], ['youth', 'Synthetic Youth Editor', 'editor', 'section']]) {
    const id = Number(run("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)", `${key}@synthetic.invalid`, name, role, access, now, now, now).lastInsertRowid);
    const t = randomBytes(32).toString('base64url');
    run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', sha(t), id, now, now, now + 6 * 86400000, now);
    PEOPLE[key] = { id, token: t };
  }
  run("INSERT INTO user_sections (user_id, section) VALUES (?, 'youth')", PEOPLE.youth.id);
  run("INSERT INTO app_state(key, value, updated_at) VALUES ('git_adopted_at', ?, ?)", String(now), now);
}
async function start() {
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: ROOT, stdio: ['ignore', 'ignore', process.env.VERBOSE ? 'inherit' : 'ignore'],
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, TRUST_PROXY: 'true', AUTH_SECRET: 'synthetic-review-auth-' + 's'.repeat(40), AGENT_API_TOKEN: AGENT, PUBLISH_TOKEN: '', RESEND_API_KEY: '', TURNSTILE_SECRET_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', NO_PROXY: 'localhost,127.0.0.1', NODE_OPTIONS: '--require ' + path.join(ROOT, 'scripts/test-dns-preload.cjs') },
  });
  check('built server starts', await until(async () => { try { await fetch(BASE + '/admin/login'); return true; } catch { return false; } }));
  db.exec('PRAGMA busy_timeout = 5000');
}
async function req(who, method, url, fields, headers = {}) {
  const h = { ...headers };
  if (who) h.Cookie = `__Host-imc_session=${PEOPLE[who].token}`;
  if (method !== 'GET') h.Origin = h.Origin ?? BASE;
  let body;
  if (fields instanceof FormData) body = fields;
  else if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  return { status: res.status, loc: res.headers.get('location') ?? '', text: await res.text() };
}
const row = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const ver = (id) => String(row(id).updated_at);
const state = (id) => { const r = row(id); return r.review_state === 'approved' && r.review_version !== r.updated_at ? 'submitted' : r.review_state; };
const act = (who, id, action, fields = {}, headers) => req(who, 'POST', `/api/admin/drafts/${id}/${action}`, { version: ver(id), ...fields }, headers);
const page = async (who, id, query = '') => (await req(who, 'GET', `/admin/drafts/${id}${query}`)).text;
const fieldsOf = (id, over = {}) => { const d = row(id); return { version: ver(id), title: d.title, dek: d.dek, section: d.section, area: d.area, author: d.author, date: d.date, body: d.body, ...over }; };
/** A new dashboard draft through the real "New story" button, then saved with the given fields. */
async function newDraft(who, over = {}) {
  const r = await req(who, 'POST', '/api/admin/drafts/new', { kind: 'story' });
  const id = Number(/drafts\/(\d+)/.exec(r.loc)[1]);
  if (over !== null) await act(who, id, 'save', fieldsOf(id, { title: `Synthetic review story ${id}`, section: 'news', area: 'conference', author: 'Synthetic Author', body: BODY, ...over }), { Accept: 'application/json' });
  return id;
}
const audits = (id) => q("SELECT action, user_id, detail FROM audit_log WHERE target = ? ORDER BY id", `draft:${id}`);

async function starting() {
  const own = await newDraft('writer', null);
  check('a dashboard draft starts as Draft', state(own) === 'draft');
  const form = new FormData();
  for (const [k, v] of Object.entries({ kind: 'story', name: 'Synthetic Sender', email: 'sender@example.org', church: 'Synthetic Church', section: 'news', area: 'conference', title: 'Synthetic form story', body: BODY, consent: 'yes' })) form.set(k, v);
  const sent = await req(null, 'POST', '/api/submit', form, { Accept: 'application/json', 'X-Forwarded-For': '192.0.2.10' });
  const f = one("SELECT id FROM drafts WHERE source = 'form'");
  check('a public form submission starts as Waiting for review', !!f && state(f.id) === 'submitted', `${sent.status} ${sent.text.slice(0, 200)}`);
  const agentBody = { title: 'Synthetic agent story', section: 'news', author: 'Synthetic Agent', body: BODY, sourceUrl: 'https://example.invalid/post-r1' };
  const post = (body) => fetch(BASE + '/api/agent/stories', { method: 'POST', headers: { Authorization: 'Bearer ' + AGENT, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const a = await (await post({ ...agentBody, reviewState: 'approved', review_state: 'approved', review_note: 'forged' })).json().catch(() => ({}));
  const ag = one("SELECT id FROM drafts WHERE source = 'agent'");
  check('an AI agent draft starts as Waiting for review, whatever it sends', !!ag && state(ag.id) === 'submitted' && row(ag.id).review_note === null, JSON.stringify(a));
  const read = await (await fetch(`${BASE}/api/agent/stories/${ag.id}`, { headers: { Authorization: 'Bearer ' + AGENT } })).text();
  check('...and its read-back says nothing about review', !/review_?state|review_?note|"approved"|"submitted"/i.test(read), read.slice(0, 300));
  return { form: f.id, agent: ag.id, post, agentBody };
}

async function flow() {
  // Submit: completeness first, without losing work.
  const id = await newDraft('writer', { author: '', body: '', title: '' });
  let r = await req('writer', 'POST', `/api/admin/drafts/${id}/submit`, fieldsOf(id, { title: 'Synthetic half finished story' }), { Accept: 'text/html' });
  check('submitting an unfinished draft is refused and says what is missing', r.status === 303 && /e=review_incomplete/.test(r.loc) && /missing=title_required|missing=author_required/.test(r.loc) && state(id) === 'draft', r.loc);
  check('...after saving what was typed', row(id).title === 'Synthetic half finished story', row(id).title);
  let html = (await req('writer', 'GET', r.loc)).text;
  check('...and the page lists it in plain words', html.includes('id="review-missing"') && html.includes('Add an author') && html.includes('Add the story text') && !html.includes('before publishing.</li>'));
  check('...ignoring made-up codes in the address', !(await page('writer', id, '?missing=%3Cscript%3E,nope,__proto__')).includes('id="review-missing"'));
  check('nothing was audited for the refusal', !audits(id).some((a) => a.action === 'draft.submit'));

  r = await req('writer', 'POST', `/api/admin/drafts/${id}/submit`, fieldsOf(id, { author: 'Synthetic Author', body: BODY }), { Accept: 'text/html' });
  check('a complete draft is saved and submitted in one plain post', /n=review_submitted/.test(r.loc) && state(id) === 'submitted' && row(id).author === 'Synthetic Author', r.loc);
  html = await page('writer', id);
  check('the writer sees it read only, with Withdraw', html.includes('id="draft-read-only"') && html.includes('id="withdraw-form"') && !html.includes('data-review-action="submit"') && /<fieldset[^>]*disabled/.test(html));
  const frozen = JSON.stringify(row(id));
  r = await act('writer', id, 'save', fieldsOf(id, { title: 'Changed while waiting' }), { Accept: 'application/json' });
  check('autosave is refused with a plain reason', r.status === 403 && /with a reviewer/.test(r.text), `${r.status} ${r.text}`);
  r = await act('writer', id, 'save', fieldsOf(id, { title: 'Changed while waiting' }), { Accept: 'text/html' });
  check('...and so is a plain form save', r.status === 303 && r.loc.endsWith('e=review_locked'), r.loc);
  r = await act('writer', id, 'photos', { op: 'delete:1' });
  check('...and a photo action', r.loc.endsWith('e=review_locked'), r.loc);
  r = await req('writer', 'POST', `/api/admin/drafts/${id}/revisions`, { version: ver(id), revisionId: '1' });
  check('...and a revision restore', r.status === 403, `${r.status}`);
  r = await act('writer', id, 'submit', fieldsOf(id, { title: 'Changed while waiting' }));
  check('...and submitting the form again with changes', r.status === 303 && JSON.stringify(row(id)) === frozen, r.loc);
  check('...the draft is exactly as submitted', JSON.stringify(row(id)) === frozen);
  for (const action of ['approve', 'changes', 'publish', 'schedule', 'reject']) {
    r = await act('writer', id, action, { review_note: 'x' });
    check(`writer ${action} is 403 and unchanged`, r.status === 403 && JSON.stringify(row(id)) === frozen, `${r.status}`);
  }
  // Forged and stale requests.
  r = await act('editor', id, 'approve', {}, { Origin: 'https://evil.invalid' });
  check('a cross-origin approve is 403', r.status === 403 && JSON.stringify(row(id)) === frozen);
  r = await req(null, 'POST', `/api/admin/drafts/${id}/approve`, { version: ver(id) });
  check('a signed-out approve is 401', r.status === 401 && JSON.stringify(row(id)) === frozen, `${r.status}`);
  r = await act('youth', id, 'approve');
  check('a section editor of another section gets 404', r.status === 404 && JSON.stringify(row(id)) === frozen, `${r.status}`);
  const old = String(row(id).updated_at - 1);
  for (const [who, action] of [['editor', 'approve'], ['editor', 'changes'], ['writer', 'withdraw']]) {
    r = await req(who, 'POST', `/api/admin/drafts/${id}/${action}`, { version: old, review_note: 'Synthetic' });
    check(`a stale ${action} is refused and unchanged`, r.loc.endsWith('e=conflict') && JSON.stringify(row(id)) === frozen, r.loc);
  }
  r = await req('editor', 'POST', `/api/admin/drafts/${id}/approve`, {});
  check('an approve without a version is refused', r.loc.endsWith('e=stale_page') && JSON.stringify(row(id)) === frozen, r.loc);

  // Request changes.
  r = await act('editor', id, 'changes', { review_note: '   \r\n ' });
  check('a note is required', r.loc.endsWith('e=review_note_required') && state(id) === 'submitted', r.loc);
  r = await act('editor', id, 'changes', { review_note: 'n'.repeat(2001) });
  check('a note over 2,000 characters is refused', r.loc.endsWith('e=review_note_long') && state(id) === 'submitted', r.loc);
  const NOTE = 'Please add the date <script>alert(1)</script> & "where" it was.\r\nSecond line, note-marker-5521.';
  r = await act('editor', id, 'changes', { review_note: NOTE });
  check('request changes stores the plain note', r.loc.endsWith('n=review_changes') && state(id) === 'changes' && row(id).review_note === NOTE.replace('\r\n', '\n') && row(id).review_note_by === PEOPLE.editor.id, r.loc);
  html = await page('writer', id);
  check('the writer sees the note at the top, escaped', html.includes('id="review-note"') && html.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && !html.includes('<script>alert(1)') && html.indexOf('id="review-note"') < html.indexOf('id="draft-form"') && html.includes('Submit again for review'));
  check('...and can edit again', (await act('writer', id, 'save', fieldsOf(id, { title: `Synthetic review story ${id}, dated` }), { Accept: 'application/json' })).status === 200 && state(id) === 'changes' && !!row(id).review_note);
  r = await act('writer', id, 'submit');
  check('resubmitting clears the note', r.loc.endsWith('n=review_submitted') && state(id) === 'submitted' && row(id).review_note === null && !(await page('writer', id)).includes('note-marker-5521'), r.loc);

  // Approve, edits after approval, withdraw.
  r = await act('editor', id, 'approve');
  check('approve records the step and publishes nothing', r.loc.endsWith('n=review_approved') && state(id) === 'approved' && row(id).status === 'in_review' && row(id).publish_at === null && !one('SELECT 1 x FROM stories'), r.loc);
  check('...the writer cannot edit an approved draft', (await act('writer', id, 'save', fieldsOf(id, { title: 'x' }), { Accept: 'application/json' })).status === 403 && (await page('writer', id)).includes('Approved.'));
  await act('editor', id, 'save', fieldsOf(id, { title: `Synthetic review story ${id}, polished` }), { Accept: 'application/json' });
  check('a reviewer’s edit keeps the approval', state(id) === 'approved', state(id));
  await act('editor', id, 'schedule', { publish_at: '2027-05-01T09:00' });
  check('...so does scheduling', state(id) === 'approved' && row(id).publish_at !== null);
  r = await act('writer', id, 'withdraw');
  check('a scheduled draft cannot be withdrawn', r.loc.endsWith('e=review_scheduled') && state(id) === 'approved', r.loc);
  r = await act('editor', id, 'approve');
  check('...approving it again leaves the schedule and its owner', state(id) === 'approved' && row(id).publish_at !== null && row(id).updated_by === PEOPLE.editor.id);
  r = await act('editor', id, 'changes', { review_note: 'One more thing' });
  check('request changes on a scheduled draft removes the schedule and says so', r.loc.endsWith('n=review_changes_unscheduled') && row(id).publish_at === null && state(id) === 'changes', r.loc);
  check('...in words on the page', (await page('editor', id, '?n=review_changes_unscheduled')).includes('The scheduled publish was removed'));
  await act('writer', id, 'submit');
  await act('editor', id, 'approve');
  await act('editor', id, 'save', fieldsOf(id, { section: 'youth', area: 'youth' }), { Accept: 'application/json' });
  check('moving an approved draft returns it to submitted', state(id) === 'submitted', state(id));
  await act('youth', id, 'approve');
  check('...where the new section’s editor can approve it', state(id) === 'approved');
  r = await act('writer', id, 'withdraw');
  check('the writer can withdraw an approved draft that is not scheduled', r.loc.endsWith('n=review_withdrawn') && state(id) === 'draft', r.loc);

  // Audit: the four actions, ids only.
  const log = audits(id);
  check('every transition is audited, with no detail', ['draft.submit', 'draft.withdraw', 'draft.request_changes', 'draft.approve'].every((a) => log.some((l) => l.action === a)) && log.filter((l) => /^draft\.(submit|withdraw|request_changes|approve)$/.test(l.action)).every((l) => l.detail === null && l.user_id), JSON.stringify(log.slice(-5)));
  check('...and the note’s text is nowhere in the log', !JSON.stringify(q('SELECT * FROM audit_log')).includes('note-marker'));
  check('the unschedule is audited with its reason', log.some((l) => l.action === 'draft.unschedule' && l.detail.includes('changes_requested')));

  // Publish, unpublish, reopen, reject, restore.
  await act('writer', id, 'submit');
  r = await act('editor', id, 'publish');
  check('a reviewer publishes straight from submitted', /n=published/.test(r.loc) && row(id).status === 'published' && row(id).review_state === 'draft' && row(id).review_note === null, r.loc);
  check('...the public story has no review data', !(await req(null, 'GET', `/stories/${row(id).slug}/`)).text.includes('note-marker'));
  const slug = row(id).slug;
  await req('editor', 'POST', '/api/admin/stories/unpublish', { slug });
  check('unpublished back to review is submitted', row(id).status === 'in_review' && state(id) === 'submitted', state(id));
  await act('editor', id, 'reject', { note: 'Synthetic' });
  await act('editor', id, 'restore');
  check('rejected then restored is submitted', state(id) === 'submitted' && row(id).review_note === null);
  await act('editor', id, 'publish');
  await req('editor', 'POST', '/api/admin/stories/edit', { slug });
  check('reopening a live story starts at Draft', row(id).status === 'in_review' && state(id) === 'draft', state(id));
  await act('editor', id, 'publish');
  const re = await fetch(BASE + '/api/agent/stories/reopen', { method: 'POST', headers: { Authorization: 'Bearer ' + AGENT, 'Content-Type': 'application/json' }, body: JSON.stringify({ slug, requestId: 'synthetic-review-reopen-1', changes: { title: 'Synthetic title from the agent' } }) });
  check('an agent reopening a live story waits for review', re.status === 201 && row(id).status === 'in_review' && state(id) === 'submitted' && row(id).title === 'Synthetic title from the agent', `${re.status} ${state(id)}`);
  const again = await fetch(BASE + '/api/agent/stories/reopen', { method: 'POST', headers: { Authorization: 'Bearer ' + AGENT, 'Content-Type': 'application/json' }, body: JSON.stringify({ slug, requestId: 'synthetic-review-reopen-2', changes: { title: 'Synthetic second go' } }) });
  const answer = await again.json();
  check('a second agent reopen says the draft is already open for review', again.status === 409 && answer.error === 'already_reviewed' && JSON.stringify(answer).includes('This draft is already open for review.') && !JSON.stringify(answer).includes('An editor has opened'), JSON.stringify(answer));
  check('...and is listed under Waiting for review', (await req('editor', 'GET', '/admin?review=submitted')).text.includes('Synthetic title from the agent'));
}

async function lists(ids) {
  run("UPDATE drafts SET status = 'rejected' WHERE status IN ('new', 'in_review') AND id NOT IN (?, ?)", ids.form, ids.agent);
  const make = async (title, then) => { const id = await newDraft('writer', { title }); await then(id); return id; };
  await make('Listed draft one', async () => {});
  await make('Listed waiting one', (id) => act('writer', id, 'submit'));
  await make('Listed changes one', async (id) => { await act('writer', id, 'submit'); await act('editor', id, 'changes', { review_note: 'Synthetic list note' }); });
  const approved = await make('Listed approved one', async (id) => { await act('writer', id, 'submit'); await act('editor', id, 'approve'); });
  const stale = await make('Listed stale approval', async (id) => { await act('writer', id, 'submit'); await act('editor', id, 'approve'); });
  run('UPDATE drafts SET updated_at = updated_at + 1 WHERE id = ?', stale); // what an older image's save does
  const titles = async (who, query) => [...(await req(who, 'GET', '/admin' + query)).text.split('<tbody>')[1]?.matchAll(/class="adm-title"[^>]*>([^<]*)</g) ?? []].map((m) => m[1]).sort().join('|');
  const all = await titles('editor', '');
  check('no filter shows everything open', all.split('|').length === 7, all);
  check('review=draft', (await titles('editor', '?review=draft')) === 'Listed draft one');
  check('review=submitted (and an outdated approval)', (await titles('editor', '?review=submitted')) === 'Listed stale approval|Listed waiting one|Synthetic agent story|Synthetic form story', await titles('editor', '?review=submitted'));
  check('review=changes', (await titles('editor', '?review=changes')) === 'Listed changes one');
  check('review=approved', (await titles('editor', '?review=approved')) === 'Listed approved one', await titles('editor', '?review=approved'));
  for (const bad of ['?review=%27%20OR%201=1--', '?review=APPROVED', '?review=x', '?review=']) check(`an unknown filter value is ignored: ${bad}`, (await titles('editor', bad)) === all);
  check('a Contributor’s filter stays within their own drafts', (await titles('writer', '?review=submitted')) === 'Listed stale approval|Listed waiting one');
  check('a closed draft never matches', (await titles('editor', '?status=all&review=draft')) === 'Listed draft one');
  const list = (await req('editor', 'GET', '/admin')).text;
  check('rows carry a badge for the step', ['draft', 'submitted', 'changes', 'approved'].every((s) => list.includes(`data-review-badge="${s}"`)));
  const filtered = (await req('editor', 'GET', '/admin?review=approved&q=Listed')).text;
  check('the filter is shown as a removable chip and kept in links', filtered.includes('Review: Approved') && /href="\/admin\?q=Listed&#38;review=approved&#38;sort=title"|href="\/admin\?q=Listed&amp;review=approved&amp;sort=title"/.test(filtered), /href="[^"]*sort=title[^"]*"/.exec(filtered)?.[0]);
  for (const action of ['publish', 'edit', 'reject']) {
    const r = await req('editor', 'POST', '/admin/bulk', { action, back: '/admin?review=approved&q=Listed', id: String(approved), [`v_${approved}`]: ver(approved) });
    check(`"back" keeps the filter through bulk ${action}`, /\/admin\?q=Listed&(amp;|#38;)review=approved/.test(r.text), `${r.status} ${/href="\/admin[^"]*"/.exec(r.text)?.[0]}`);
  }
  const hostile = await req('editor', 'POST', '/admin/bulk', { action: 'publish', back: 'https://evil.invalid/?review=approved', id: String(approved), [`v_${approved}`]: ver(approved) });
  check('...and a hostile "back" is not echoed', !hostile.text.includes('evil.invalid'));
  const r = await req('editor', 'POST', '/admin/bulk', { action: 'edit', step: 'run', tick_featured: '1', e_featured: 'on', id: String(approved), [`v_${approved}`]: ver(approved) });
  check('a reviewer’s bulk edit keeps the approval', state(approved) === 'approved' && row(approved).featured === 1, `${r.status} ${state(approved)}`);
}

/** The points from the review of the first version. */
async function followUps(ids) {
  // Plain form posts never answer with JSON.
  const id = await newDraft('writer', { title: 'Synthetic field error story' });
  const long = { keyPointsPresent: '1', keyPoint0: 'k'.repeat(161) };
  for (const [who, action, step] of [['writer', 'submit', 'draft'], ['editor', 'approve', 'submitted'], ['editor', 'changes', 'submitted']]) {
    if (step === 'submitted' && state(id) !== 'submitted') await act('writer', id, 'submit');
    const before = JSON.stringify(row(id));
    const r = await req(who, 'POST', `/api/admin/drafts/${id}/${action}`, fieldsOf(id, { ...long, review_note: 'Synthetic' }), { Accept: 'text/html,application/xhtml+xml' });
    check(`${action} with a field error answers a page, not JSON`, r.status === 303 && r.loc.endsWith('e=save_invalid') && JSON.stringify(row(id)) === before, `${r.status} ${r.loc} ${r.text.slice(0, 100)}`);
    check(`...with a readable message (${action})`, (await req(who, 'GET', r.loc)).text.includes('Some fields were not valid, so nothing was saved.'));
  }
  // The missing list never hides another error.
  const other = await page('writer', id, '?e=conflict&missing=title_required');
  check('?missing= does not hide another error', other.includes('role="alert">Someone else changed this draft') && !other.includes('id="review-missing"'));
  check('...nor does a made-up list', (await page('writer', id, '?e=review_incomplete&missing=nope')).includes('Not sent for review yet. Your work is saved.'));

  // Hints before submitting.
  const bare = await newDraft('writer', { title: 'Synthetic unfinished story', author: '' });
  let html = await page('writer', bare);
  const hint = (h, text) => new RegExp(`<li data-problem="[a-zA-Z]+"(?![^>]*hidden)[^>]*><a[^>]*>${text}`).test(h.split('id="review-hints"')[1]?.split('</details>')[0] ?? '');
  check('the writer is told what is missing before submitting', hint(html, 'Author is missing') && !hint(html, 'Headline is missing'));
  run("UPDATE drafts SET announcement = ? WHERE id = ?", JSON.stringify({ kind: 'event', links: [] }), bare);
  html = await page('writer', bare);
  check('...including a missing event date', hint(html, 'Event date is missing'), html.slice(html.indexOf('review-hints'), html.indexOf('review-hints') + 600));

  // Request changes where nobody can resubmit.
  const NOBODY = 'Edit it yourself, then publish it or put it back in review.';
  await act('editor', ids.form, 'changes', { review_note: 'Synthetic form note' });
  html = await page('editor', ids.form);
  check('a form draft with changes requested says no writer can resubmit it', state(ids.form) === 'changes' && html.includes(NOBODY) && html.includes('Put back in review') && !html.includes('Waiting for the writer'));
  await act('writer', id, 'submit');
  if (state(id) !== 'submitted') throw new Error('fixture');
  await act('editor', id, 'changes', { review_note: 'Synthetic writer note' });
  html = await page('editor', id);
  check('...and a writer’s draft does not say that', !html.includes(NOBODY) && html.includes('Waiting for the writer'));

  // An Editor's own draft can be sent to a colleague.
  const mine = await newDraft('editor', { title: 'Synthetic editor’s own story' });
  check('an Editor’s own draft offers Send for review', (await page('editor', mine)).includes('>Send for review</button>'));
  check('...someone else’s draft does not', !(await page('editor', bare)).includes('>Send for review</button>'));
  const sent = await act('editor', mine, 'submit');
  check('...and it then waits for review', sent.loc.endsWith('n=review_submitted') && state(mine) === 'submitted', sent.loc);

  // No editor's name beside the time of a review step.
  const timed = await newDraft('writer', { title: 'Synthetic timing story' });
  const line = async () => (await page('editor', timed)).split('id="save-status"')[1].split('</p>')[0];
  check('after an edit the line names who saved', /Last saved[\s\S]*by Synthetic Writer/.test(await line()));
  await act('writer', timed, 'submit');
  await act('editor', timed, 'approve');
  check('after a review step it says Last changed, without a name', /Last changed/.test(await line()) && !/ by Synthetic/.test(await line()), await line());
  await act('editor', timed, 'save', fieldsOf(timed, { title: 'Synthetic timing story, edited' }), { Accept: 'application/json' });
  check('...and names the editor again after their edit', /Last saved[\s\S]*by Synthetic Editor/.test(await line()));

  // Featured differing from the live story is shown to someone who may set it.
  const feat = await newDraft('editor', { title: 'Synthetic featured difference story' });
  await act('editor', feat, 'publish');
  await req('editor', 'POST', '/api/admin/stories/edit', { slug: row(feat).slug });
  check('no difference, no Featured warning', !(await page('editor', feat)).includes('id="featured-will-change"'));
  run('UPDATE drafts SET featured = 1 WHERE id = ?', feat);
  const warned = await page('editor', feat);
  check('the Publish tab tells an Editor that Featured differs from the live story', /id="featured-will-change"[^>]*>This draft has Featured <strong>on<\/strong>, but the live story has it <strong>off<\/strong>/.test(warned), warned.slice(warned.indexOf('featured-will'), warned.indexOf('featured-will') + 300));

  // "In review" is now "Opened" wherever people read it.
  const list = (await req('editor', 'GET', '/admin?status=in_review')).text;
  check('the list says Opened, with its note', />Opened<\/span>\s*<strong>/.test(list) && list.includes('Someone has started on it') && list.includes('>Opened</option>') && !/>\s*In review\s*</.test(list));
}

async function unreadable() {
  const id = await newDraft('writer');
  db.exec('PRAGMA ignore_check_constraints = ON');
  run('UPDATE drafts SET story_blocks = ? WHERE id = ?', JSON.stringify([{ id: 'x1', type: 'hologram' }]), id);
  const before = JSON.stringify(row(id));
  let r = await act('writer', id, 'submit');
  check('an unreadable draft cannot be submitted', r.loc.endsWith('e=modules_newer') && JSON.stringify(row(id)) === before, r.loc);
  run("UPDATE drafts SET review_state = 'submitted' WHERE id = ?", id);
  r = await act('editor', id, 'approve');
  check('...or approved', r.loc.endsWith('e=modules_newer') && state(id) === 'submitted', r.loc);
  check('...and its page shows the step', (await page('editor', id)).includes('id="draft-review">Review: <strong>Waiting for review</strong>'));
  run("UPDATE drafts SET story_blocks = '[]' WHERE id = ?", id);
}

// ---- browser ----
async function inBrowser() {
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'));
  const { chromium } = require('playwright');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const open = async (who, url, { width = 1280, js = true } = {}) => {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, bypassCSP: true, javaScriptEnabled: js });
    await ctx.addCookies([{ name: '__Host-imc_session', value: PEOPLE[who].token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    const p = await ctx.newPage();
    p.errors = [];
    p.on('pageerror', (e) => p.errors.push(e.message));
    await p.goto(BASE + url, { waitUntil: 'networkidle' });
    return p;
  };
  const done = (p, code) => p.waitForURL((u) => u.searchParams.get('n') === code, { timeout: 15000 }).then(() => true, () => false);

  // Without JavaScript: unsaved typing goes with Submit, Approve and Request changes.
  const a = await newDraft('writer', { title: 'Synthetic no script story' });
  let p = await open('writer', `/admin/drafts/${a}`, { js: false });
  await p.fill('#f-title', 'Synthetic no script story, typed');
  await p.locator('#review-card summary').click();
  await p.locator('[data-review-action="submit"]').click();
  check('no JavaScript: submit saves the typed text first', (await done(p, 'review_submitted')) && row(a).title === 'Synthetic no script story, typed' && state(a) === 'submitted', `${p.url()} ${row(a).title}`);
  await p.locator('#withdraw-form button').click();
  check('no JavaScript: withdraw', (await done(p, 'review_withdrawn')) && state(a) === 'draft');
  await act('writer', a, 'submit');
  await p.context().close();
  p = await open('editor', `/admin/drafts/${a}`, { js: false });
  await p.fill('#f-title', 'Synthetic no script story, fixed by the reviewer');
  await p.locator('[data-review-action="approve"]').click();
  check('no JavaScript: approve saves the reviewer’s edit first', (await done(p, 'review_approved')) && /fixed by the reviewer$/.test(row(a).title) && state(a) === 'approved', `${p.url()} ${row(a).title}`);
  await p.fill('#review-note-input', 'Synthetic note without scripts');
  await p.locator('[data-review-action="changes"]').click();
  check('no JavaScript: request changes', (await done(p, 'review_changes')) && state(a) === 'changes' && row(a).review_note === 'Synthetic note without scripts', p.url());
  await p.context().close();
  // A stale tab never sends an older version.
  await act('writer', a, 'submit');
  p = await open('editor', `/admin/drafts/${a}`, { js: false });
  await act('editor', a, 'save', fieldsOf(a, { title: 'Synthetic newer title' }), { Accept: 'application/json' });
  await p.locator('[data-review-action="approve"]').click();
  await p.waitForLoadState('networkidle');
  check('no JavaScript: a stale approve is refused', row(a).title === 'Synthetic newer title' && state(a) === 'submitted' && p.url().includes('e=conflict'), p.url());
  await p.context().close();

  // Not saved: the draft went to review in another tab.
  const lost = await newDraft('writer', { title: 'Synthetic two tabs story' });
  const upload = new FormData();
  upload.set('version', ver(lost)); upload.set('op', 'upload'); upload.set('photos', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')], { type: 'image/png' }), 'x.png');
  await req('writer', 'POST', `/api/admin/drafts/${lost}/photos`, upload);
  p = await open('writer', `/admin/drafts/${lost}`);
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await act('writer', lost, 'submit');
  await p.fill('#f-title', 'Synthetic words typed too late');
  await p.fill('#f-body', 'Synthetic body typed too late, which must not be lost.');
  await p.locator('#save-btn').click();
  await p.locator('#conflict').waitFor({ state: 'visible' });
  let banner = await p.locator('#conflict').innerText();
  check('a locked draft says nothing was saved and to copy first', /not saved/.test(banner) && /Copy what you just typed first/.test(banner) && /withdraw it from review/.test(banner), banner);
  await p.locator('[data-copy-unsaved]').click();
  await p.waitForFunction(() => document.querySelector('[data-copy-status]').textContent);
  const copied = await p.evaluate(() => navigator.clipboard.readText());
  check('Copy my text copies the unsaved title and body', copied.includes('Synthetic words typed too late') && copied.includes('typed too late, which must not be lost'), copied);
  // Every other changed text box comes too, with its label.
  await p.evaluate(() => {
    const set = (name, value) => { const el = document.getElementById('draft-form').elements.namedItem(name); el.value = value; };
    set('keyPoint0', 'Synthetic late key point'); set('author', 'Synthetic Late Author'); set('church', 'Synthetic Late Church'); set('photoCredit', 'Synthetic late credit');
    set('eventDate', '2027-03-04'); set('eventLocation', 'Synthetic late hall');
    for (const el of document.querySelectorAll('input[name^="photo_"][name$="_caption"]')) el.value = 'Synthetic late caption';
    for (const el of document.querySelectorAll('input[name^="photo_"][name$="_alt"]')) el.value = 'Synthetic late description';
  });
  await p.locator('[data-copy-unsaved]').click();
  await sleep(300);
  const full = await p.evaluate(() => navigator.clipboard.readText());
  for (const [label, value] of [['Key point 1', 'Synthetic late key point'], ['Author', 'Synthetic Late Author'], ['Church', 'Synthetic Late Church'], ['Photo credit', 'Synthetic late credit'], ['Event date', '2027-03-04'], ['Event location', 'Synthetic late hall'], ['Photo 1, Caption (shown under the photo, optional)', 'Synthetic late caption'], ['Photo 1, Alt text', 'Synthetic late description']]) {
    check(`...and ${label}, with its label`, new RegExp(`${label.replace(/[()]/g, '\\$&')}[^\n]*: ${value}`).test(full), full);
  }
  check('...and nothing was saved', row(lost).title === 'Synthetic two tabs story');
  if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'writer-not-saved-1280.png') });
  await p.context().close();

  // A reviewer's note survives a conflict, and Approve asks before leaving it behind.
  const noted = await newDraft('writer', { title: 'Synthetic noted story' });
  await act('writer', noted, 'submit');
  p = await open('editor', `/admin/drafts/${noted}`);
  const openTab = () => p.locator('#studio-tab-review').click();
  const kept = () => p.evaluate((k) => sessionStorage.getItem(k), `imc.reviewNote.${PEOPLE.editor.id}.${noted}`);
  await openTab();
  await p.fill('#review-note-input', 'Synthetic long note that must survive');
  await act('editor', noted, 'save', fieldsOf(noted, { title: 'Synthetic noted story, moved on' }), { Accept: 'application/json' });
  await p.locator('[data-review-action="changes"]').click();
  await p.waitForURL((u) => u.searchParams.get('e') === 'conflict');
  await openTab();
  check('the note is still there after a conflict', (await p.inputValue('#review-note-input')) === 'Synthetic long note that must survive' && state(noted) === 'submitted');
  let asked = '';
  p.once('dialog', (d) => { asked = d.message(); void d.dismiss(); });
  await p.locator('[data-review-action="approve"]').click();
  await sleep(500);
  check('Approve asks first when a note is typed, and Cancel approves nothing', /Approve anyway/.test(asked) && state(noted) === 'submitted', asked);
  await p.locator('[data-review-action="changes"]').click();
  check('the note is sent', (await done(p, 'review_changes')) && row(noted).review_note === 'Synthetic long note that must survive');
  check('...and only then forgotten', (await kept()) === null);
  await act('writer', noted, 'submit');
  await p.reload({ waitUntil: 'networkidle' });
  await openTab();
  check('...not restored into the next review', (await p.inputValue('#review-note-input')) === '');
  await p.fill('#review-note-input', 'Synthetic note left behind');
  p.once('dialog', (d) => void d.accept());
  await p.locator('[data-review-action="approve"]').click();
  check('approving anyway approves and forgets the note', (await done(p, 'review_approved')) && state(noted) === 'approved' && (await kept()) === null);
  await openTab();
  await p.fill('#review-note-input', 'Synthetic note at sign out');
  check('a typed note is kept in this tab', (await kept()) === 'Synthetic note at sign out');
  await p.evaluate(() => sessionStorage.setItem('imc.reviewNote.999999.1', 'Synthetic note of another person'));
  await p.reload({ waitUntil: 'networkidle' });
  check('another person’s note is dropped on load, mine is kept', (await p.evaluate(() => sessionStorage.getItem('imc.reviewNote.999999.1'))) === null && (await kept()) === 'Synthetic note at sign out');
  await act('editor', noted, 'reject', { note: 'Synthetic' });
  await p.reload({ waitUntil: 'networkidle' });
  check('the note of a closed draft is dropped', (await kept()) === null);
  await act('editor', noted, 'restore');
  await act('writer', noted, 'submit');
  await p.reload({ waitUntil: 'networkidle' });
  await openTab();
  await p.fill('#review-note-input', 'Synthetic note at sign out');
  // Stop the request itself so the shared test session stays signed in.
  await p.route('**/api/admin/logout', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>signed out</p>' }));
  // Wait for the navigation itself: "network idle" can already be true before it starts.
  await Promise.all([p.waitForURL('**/api/admin/logout'), p.evaluate(() => document.querySelector('form[action="/api/admin/logout"]').requestSubmit())]);
  check('signing out forgets it', (await kept()) === null);
  await p.context().close();

  // With JavaScript, by keyboard.
  const b = await newDraft('writer', { title: 'Synthetic keyboard story' });
  p = await open('writer', `/admin/drafts/${b}`);
  await p.fill('#f-title', 'Synthetic keyboard story, unsaved words');
  await p.locator('.ed-bar [data-open-review]').focus();
  await p.keyboard.press('Enter');
  check('the top bar button opens the confirmation and focuses it', await p.evaluate(() => document.activeElement?.tagName === 'SUMMARY' && document.querySelector('[data-review-confirm]').open));
  check('...which says they can’t edit while it is reviewed', /won’t be able to change it until/.test(await p.locator('#review-card').innerText()));
  check('...and nothing has been submitted yet', state(b) === 'draft');
  await p.keyboard.press('Tab');
  await p.keyboard.press('Enter');
  check('keyboard submit saves then submits', (await done(p, 'review_submitted')) && row(b).title.endsWith('unsaved words') && state(b) === 'submitted', `${p.url()} ${row(b).title}`);
  check('...without script errors', p.errors.length === 0, p.errors.join());
  await p.context().close();
  p = await open('editor', `/admin/drafts/${b}`);
  await p.locator('#studio-tab-review').click();
  await p.locator('[data-review-action="approve"]').focus();
  await p.keyboard.press('Enter');
  check('keyboard approve', (await done(p, 'review_approved')) && state(b) === 'approved', p.url());
  await p.locator('#studio-tab-review').click();
  await p.fill('#review-note-input', 'Synthetic keyboard note');
  await p.locator('[data-review-action="changes"]').click();
  check('request changes with JavaScript sends the note', (await done(p, 'review_changes')) && row(b).review_note === 'Synthetic keyboard note' && state(b) === 'changes', p.url());
  await p.context().close();

  // Screenshots, axe, width and tap targets.
  run("UPDATE drafts SET status = 'rejected' WHERE status IN ('new', 'in_review')");
  const draftId = await newDraft('writer', { title: 'Synthetic church picnic recap' });
  const waitingId = await newDraft('writer', { title: 'Synthetic choir weekend' });
  await act('writer', waitingId, 'submit');
  const changesId = await newDraft('writer', { title: 'Synthetic pathfinder campout' });
  await act('writer', changesId, 'submit');
  await act('editor', changesId, 'changes', { review_note: 'Lovely story. Please add which day the campout was, and check how the pathfinder club spells its name.' });
  const approvedId = await newDraft('writer', { title: 'Synthetic health fair' });
  await act('writer', approvedId, 'submit');
  await act('editor', approvedId, 'approve');
  const pages = [
    ['writer-draft', 'writer', `/admin/drafts/${draftId}`, async (pg) => { await pg.locator('#review-card summary').click(); }],
    ['writer-submitted', 'writer', `/admin/drafts/${waitingId}`],
    ['writer-changes', 'writer', `/admin/drafts/${changesId}`],
    ['reviewer-publish-tab', 'editor', `/admin/drafts/${waitingId}`, async (pg, width) => { if (width < 600) await pg.locator('.studio-mobile-actions [data-open-panel="review"]').click(); else await pg.locator('#studio-tab-review').click(); }],
    ['list', 'editor', '/admin'],
    ['list-filtered', 'editor', '/admin?review=submitted'],
    ['writer-list', 'writer', '/admin'],
  ];
  for (const [name, who, url, then] of pages) for (const width of [390, 1280]) {
    const pg = await open(who, url, { width });
    if (then) await then(pg, width);
    if (SHOTS) await pg.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: true });
    check(`no script errors on ${name} at ${width}`, pg.errors.length === 0, pg.errors.join(' | '));
    check(`no sideways scroll on ${name} at ${width}`, await pg.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    const small = await pg.evaluate(() => Array.from(document.querySelectorAll('[data-review-action], [data-open-review], #review-card summary, #withdraw-form button, select[name="review"], #review-note-input'))
      .filter((el) => el.getClientRects().length).map((el) => [el.textContent.trim().slice(0, 30), Math.round(el.getBoundingClientRect().height)]).filter(([, h]) => h < 44));
    check(`review controls are at least 44px on ${name} at ${width}`, small.length === 0, JSON.stringify(small));
    if (process.env.AXE_JS) {
      await pg.addScriptTag({ path: process.env.AXE_JS });
      const found = await pg.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`));
      check(`axe ${name} ${width}`, found.length === 0, found.join(' | '));
    }
    await pg.context().close();
  }
}

try {
  setup();
  await start();
  const ids = await starting();
  section('starting steps');
  await flow();
  section('submit, changes, approve');
  await lists(ids);
  section('lists');
  await followUps(ids);
  section('follow-ups');
  await unreadable();
  section('unreadable');
  await inBrowser();
  section('browser');
} catch (err) {
  fails++;
  console.log('FAIL  test crashed', err);
} finally {
  if (browser) await browser.close();
  server?.kill();
  db?.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
