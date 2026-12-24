#!/usr/bin/env node
// Issue #179, the review rules: (1) the pure state machine, (2) migration 044 on a populated database, (3) table-driven:
// sequences of steps by a writer (a Contributor, or a section editor outside their section), a section editor inside the
// section, an Editor, the AI agent, Studio, the scheduler and an older image, on one draft, calling the app's own shared
// functions (loaded through Vite; no server). The default run explores every step from every distinct situation reachable
// in up to DEPTH (4) steps (a situation already explored at least as deeply is not explored again); EXHAUSTIVE=1 runs
// every sequence without that shortcut (about an hour). The default run also tries every sequence of three steps.
// SELF_CHECK=1 plants known faults and fails unless each is caught. After every step:
//   (a) an approved draft's content equals what was last approved, or changed by someone who may publish it;
//   (b) a writer never changes content while it is submitted, approved or scheduled;
//   (c) nothing is published without someone who may publish it deciding to.
// Throwaway DATA_DIR, synthetic data only, no network.
//   node scripts/test-review-rule.mjs        # from the repo root; DEPTH (default 4), EXHAUSTIVE=1, SELF_CHECK=1, KINDS
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { nextReviewState, readReviewState, REVIEW_STATES } from '../src/lib/review-state.ts';

const ROOT = process.cwd();
const DEPTH = Number(process.env.DEPTH || 4);
const EXHAUSTIVE = process.env.EXHAUSTIVE === '1';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-review-rule-'));
process.env.DATA_DIR = scratch;
for (const k of ['GDRIVE_SERVICE_ACCOUNT_JSON', 'GDRIVE_FOLDER_ID', 'RESEND_API_KEY', 'DISCORD_WEBHOOK_URL']) delete process.env[k];

// Faults planted in the app's source as it is loaded (never on disk), to show this test still catches them: MUTANT=<name>
// runs with one of them, SELF_CHECK=1 runs each in turn and fails unless every one is caught.
const MUTANTS = {
  'a writer may save a locked draft that has a photo': ['/src/lib/drafts.ts', "if (!can(actor, 'draft.edit', item)) return lockedByReview", "if (!can(actor, 'draft.edit', item) && listPhotos(id).length === 0) return lockedByReview"],
  'a move to another section keeps the approval': ['/src/lib/drafts.ts', 'if (f.section !== cur.section) {', 'if (false) {'],
  'assigning moves the draft’s version': ['/src/lib/draft-work.ts', 'work_version = work_version + 1 WHERE', 'work_version = work_version + 1, updated_at = updated_at + 1 WHERE'],
  'adding a note changes the last changer': ['/src/lib/draft-work.ts', "audit('draft.note_add'", "getDb().prepare('UPDATE drafts SET updated_by = ? WHERE id = ?').run(userId, draftId);\n    audit('draft.note_add'"],
  'request changes keeps the schedule': ['/src/lib/draft-review.ts', 'if (cur.publishAt !== null) {', 'if (false) {'],
};
const self = fileURLToPath(import.meta.url);
const child = (env) => new Promise((resolve) => {
  let out = '';
  const c = spawn(process.execPath, [self], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  c.stdout.on('data', (d) => (out += d));
  c.stderr.on('data', (d) => (out += d));
  c.on('close', (code) => resolve({ env, code, out }));
});
if (process.env.SELF_CHECK === '1') {
  fs.rmSync(scratch, { recursive: true, force: true });
  let missed = 0;
  for (const name of Object.keys(MUTANTS)) {
    const r = await child({ SELF_CHECK: '', MUTANT: name });
    const first = r.out.split('\n').find((l) => l.startsWith('FAIL  ') && l.includes(' > '));
    const caught = r.code !== 0 && !!first;
    if (!caught) missed++;
    console.log(`${caught ? 'caught' : 'NOT CAUGHT'}: ${name}${first ? `\n  e.g. ${first.slice(6, 260)}` : `\n${r.out.slice(-600)}`}`);
  }
  console.log(`${Object.keys(MUTANTS).length} planted faults, ${missed} missed`);
  process.exit(missed ? 1 : 0);
}
// One process per part, side by side, so the run stays short (KINDS=... runs those here, in this process). The default is,
// for each kind of draft, the situation search to DEPTH and every sequence to three steps; EXHAUSTIVE=1 is every sequence
// to DEPTH only.
if (!process.env.KINDS) {
  const kinds = ['contributor', 'outside', 'agent'];
  const parts = [{ KINDS: 'rules' }, ...kinds.map((KINDS) => ({ KINDS })), ...(EXHAUSTIVE ? [] : kinds.map((KINDS) => ({ KINDS, EXHAUSTIVE: '1', DEPTH: '3' })))];
  const results = await Promise.all(parts.map(child));
  fs.rmSync(scratch, { recursive: true, force: true });
  let total = 0, bad = 0;
  for (const { env, code, out } of results) {
    console.log(`== ${env.KINDS}${env.DEPTH ? ` (every sequence of ${env.DEPTH})` : ''}\n${out.trim()}`);
    total += Number(/^(\d+) sequences,/m.exec(out)?.[1] ?? 0);
    if (code !== 0) { bad++; console.log(`FAIL  ${env.KINDS} exited with ${code}`); }
  }
  console.log(`${total} sequences in all, ${bad} part(s) failed`);
  process.exit(bad || total < 1000 ? 1 : 0);
}
const ONLY_RULES = process.env.KINDS === 'rules';

let fails = 0, checks = 0;
const check = (name, ok, extra = '') => { checks++; if (!ok) { fails++; console.log(`FAIL  ${name}  ${extra}`); } };

// ================= (1) the state machine, as a table =================
if (ONLY_RULES) {
  const T = {
    // event: who: [from draft, submitted, changes, approved]; '-' = refused
    submit: { writer: ['submitted', '-', 'submitted', '-'], reviewer: ['submitted', '-', 'submitted', '-'] },
    withdraw: { writer: ['-', 'draft', '-', 'draft'], reviewer: ['-', '-', '-', '-'] },
    request_changes: { writer: ['-', '-', '-', '-'], reviewer: ['-', 'changes', '-', 'changes'] },
    approve: { writer: ['-', '-', '-', '-'], reviewer: ['-', 'approved', '-', 'approved'] },
    edit: { writer: ['draft', 'submitted', 'changes', 'submitted'], reviewer: ['draft', 'submitted', 'changes', 'approved'] },
    move: { writer: ['draft', 'submitted', 'changes', 'submitted'], reviewer: ['draft', 'submitted', 'changes', 'submitted'] },
  };
  for (const [event, by] of Object.entries(T)) for (const [who, row] of Object.entries(by)) REVIEW_STATES.forEach((from, i) => {
    const r = nextReviewState(from, event, who);
    check(`${who} ${event} from ${from} -> ${row[i]}`, row[i] === '-' ? !r.ok : r.ok && r.state === row[i], JSON.stringify(r));
    const s = nextReviewState(from, event, who, { scheduled: true });
    if (event === 'submit' || event === 'withdraw') check(`${who} ${event} from ${from} while scheduled is refused`, !s.ok);
  });
  check('unknown stored values read as submitted', ['', 'APPROVED', 'x', null, undefined, 1].every((v) => readReviewState(v, 5, 5) === 'submitted'));
  check('an approval counts only for its own version', readReviewState('approved', 5, 5) === 'approved' && readReviewState('approved', 5, 6) === 'submitted' && readReviewState('approved', null, 6) === 'submitted');
}

// ================= (2) migration 044 on a populated database =================
if (ONLY_RULES) {
  const dir = path.join(scratch, 'm044');
  const d = openDatabase(dir);
  const all = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));
  runMigrations(d, all.filter((m) => m.name < '044'));
  const user = (role, access, status = 'active') => Number(d.prepare('INSERT INTO users (email, name, role, access, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1)').run(`u${Math.random()}@synthetic.invalid`, 'Synthetic', role, access, status).lastInsertRowid);
  const writer = user('editor', 'contributor'), sec = user('editor', 'section'), editor = user('editor', 'full'), admin = user('admin', 'full'), gone = user('editor', 'contributor', 'disabled');
  d.prepare("INSERT INTO user_sections (user_id, section) VALUES (?, 'youth')").run(sec);
  const rows = [];
  const draft = (name, want, over = {}) => {
    const v = { status: 'in_review', source: 'editor', by: writer, slug: null, published: null, unpublished: null, publishAt: null, fails: 0, section: 'news', ...over };
    const id = Number(d.prepare('INSERT INTO drafts (status, source, title, section, created_at, created_by, updated_at, slug, published_at, unpublished_at, publish_at, publish_fail_count) VALUES (?, ?, ?, ?, 1, ?, 1, ?, ?, ?, ?, ?)')
      .run(v.status, v.source, name, v.section, v.by, v.slug, v.published, v.unpublished, v.publishAt, v.fails).lastInsertRowid);
    rows.push({ id, name, want });
  };
  draft('contributor own', 'draft');
  draft('contributor own new', 'draft', { status: 'new' });
  draft('contributor scheduled', 'submitted', { publishAt: 9e15 });
  draft('contributor stopped schedule', 'draft', { publishAt: 1, fails: 3 });
  draft('section editor outside', 'draft', { by: sec });
  draft('section editor outside, scheduled', 'submitted', { by: sec, publishAt: 9e15 });
  draft('section editor inside, scheduled', 'draft', { by: sec, section: 'youth', publishAt: 9e15 });
  draft('editor’s', 'submitted', { by: editor });
  draft('administrator’s', 'submitted', { by: admin });
  draft('a disabled person’s', 'submitted', { by: gone });
  draft('nobody’s', 'submitted', { by: null });
  draft('form', 'submitted', { source: 'form', by: null, status: 'new' });
  draft('agent', 'submitted', { source: 'agent', by: null, status: 'new' });
  draft('once live', 'submitted', { slug: 'synthetic-once-live', published: 1, unpublished: 2 });
  draft('published', 'draft', { status: 'published', slug: 'synthetic-live', published: 1 });
  draft('rejected', 'draft', { status: 'rejected' });
  const before = JSON.stringify(d.prepare('SELECT id, status, source, title, section, created_by, updated_at, publish_at FROM drafts ORDER BY id').all());
  const applied = runMigrations(d, all);
  check('migration 044 applies', applied[0] === '044_review_workflow.sql', applied.join());
  check('...and changes nothing else', JSON.stringify(d.prepare('SELECT id, status, source, title, section, created_by, updated_at, publish_at FROM drafts ORDER BY id').all()) === before);
  for (const r of rows) {
    const got = d.prepare('SELECT review_state, review_version, review_note FROM drafts WHERE id = ?').get(r.id);
    check(`migrated: ${r.name} is ${r.want}`, got.review_state === r.want && got.review_version === null && got.review_note === null, JSON.stringify(got));
  }
  const id = Number(d.prepare("INSERT INTO drafts (status, source, created_at, updated_at) VALUES ('new', 'form', 1, 1)").run().lastInsertRowid);
  check('a row inserted by an older image is waiting for review', d.prepare('SELECT review_state s FROM drafts WHERE id = ?').get(id).s === 'submitted');
  d.close();
}

if (ONLY_RULES) {
  fs.rmSync(scratch, { recursive: true, force: true });
  console.log(`0 sequences, ${checks} checks, ${fails} failed`);
  process.exit(fails ? 1 : 0);
}

// ================= (3) sequences =================
const setup = openDatabase(scratch);
runMigrations(setup, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
const now = Date.now();
const user = (name, role, access, sections = []) => {
  const id = Number(setup.prepare("INSERT INTO users (email, name, role, access, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)").run(`${name}@synthetic.invalid`, name, role, access, now, now).lastInsertRowid);
  for (const s of sections) setup.prepare('INSERT INTO user_sections (user_id, section) VALUES (?, ?)').run(id, s);
  return id;
};
const editor = user('editor', 'editor', 'full');
const writer = user('writer', 'editor', 'contributor');
const inside = user('inside', 'editor', 'section', ['news']);
const outside = user('outside', 'editor', 'section', ['youth']);
setup.prepare("INSERT INTO app_state (key, value, updated_at) VALUES ('git_adopted_at', ?, ?)").run(String(now), now);
setup.close();

const vite = await createServer({
  configFile: false, root: ROOT, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
  plugins: [{ name: 'no-content', resolveId: (id) => (id === 'astro:content' ? '\0no-content' : null), load: (id) => (id === '\0no-content' ? 'export const getCollection = async () => [];' : null) }, {
    name: 'planted-fault', enforce: 'pre',
    transform(code, id) {
      const [file, from, to] = MUTANTS[process.env.MUTANT] ?? [];
      if (!file || !id.split('?')[0].endsWith(file)) return null;
      if (!code.includes(from)) throw new Error(`planted fault: the source no longer contains ${from}`);
      return code.replace(from, to);
    },
  }],
});
const load = (name) => vite.ssrLoadModule(`/src/lib/${name}.ts`);
const D = await load('drafts'), R = await load('draft-review'), B = await load('bulk-actions'), P = await load('story-publish'), S = await load('scheduled-publish'), A = await load('draft-access'), G = await load('agent'), AR = await load('agent-reopen'), V = await load('draft-revisions'), E = await load('bulk-edit'), W = await load('draft-work');
const db = (await load('db/index')).getDb();

const BODY = 'Synthetic body text for the review rule, long enough to be published by anyone allowed to.';
let serial = 0;
/** Kinds of draft: a Contributor's, a section editor's outside their section, and the AI agent's. */
function fixture(kind) {
  serial++;
  if (kind === 'agent') {
    const url = `https://example.invalid/post-${serial}`;
    const r = D.upsertAgentDraft(G.parseAgentStory({ title: `Synthetic agent ${serial}`, body: BODY, section: 'news', area: 'conference', author: 'Synthetic Author', sourceUrl: url }));
    return { id: r.id, kind, url, owner: null, n: 0 };
  }
  const owner = kind === 'contributor' ? writer : outside;
  const id = D.createDraft({ source: 'editor', userId: owner, fields: { title: `Synthetic review ${serial}`, section: 'news', area: 'conference', author: 'Synthetic Author', date: '2026-10-01', body: BODY } });
  return { id, kind, owner, n: 0 };
}
const draft = (t) => D.getDraft(t.id);
const item = (t) => A.loadDraftItem(t.id);
// The whole editorial snapshot (what History keeps): text, byline, credit, layout, sections, issue, key points,
// announcement, Featured, and every photo with its caption, alt text and crop.
const fingerprint = (t) => JSON.stringify(V.editorialSnapshot(t.id, draft(t)));
const story = (t) => { const slug = draft(t).slug; return slug ? JSON.stringify(db.prepare('SELECT title, body, section, status, date FROM stories WHERE slug = ?').get(slug) ?? null) : 'null'; };
// Who may publish, written out by hand so the test does not ask the code under test: an Editor anywhere; a section editor
// only while the draft's primary section is theirs; a Contributor never.
const isReviewer = (userId, section) => userId === editor || (userId === inside && section === 'news') || (userId === outside && section === 'youth');
const save = (userId, t, over, captions = false) => {
  const d = draft(t);
  const photos = captions ? D.listPhotos(t.id) : [];
  return D.saveDraft(t.id, d.updatedAt, { ...d, ...over(d) }, new Map(), userId, null,
    new Map(photos.map((p) => [p.id, { focalX: (t.n * 7) % 100 }])), new Map(photos.map((p) => [p.id, `Synthetic caption ${t.n}`])));
};
const edit = (userId, t) => save(userId, t, (d) => ({ title: `${d.title.slice(0, 60)} x${++t.n}`, keyPoints: [`Synthetic point ${t.n}`], photoCredit: `Synthetic credit ${t.n}` }), true);
/** The bulk "Edit fields" action: on the draft while it is open, on the live story once it is closed. */
const bulk = (userId, t) => {
  const d = draft(t);
  const changes = { date: `2026-10-${String(2 + (t.n++ % 20)).padStart(2, '0')}` };
  if (D.isEditable(d)) return E.editDraftItem(t.id, d.updatedAt, changes, userId, 'test');
  return d.slug ? E.editStoryItem(d.slug, changes, userId, 'test') : { ok: false, message: 'closed' };
};
const move = (userId, t) => save(userId, t, (d) => (d.section === 'news' ? { section: 'youth', area: 'youth' } : { section: 'news', area: 'conference' }));
const upload = (userId, t) => {
  const rel = D.writeUpload(t.id, new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, t.n++]), 'png');
  return D.addUploadedPhotos(t.id, draft(t).updatedAt, userId, [{ rel, ext: 'png' }]);
};
const restoreRevision = (userId, t) => {
  const rev = db.prepare('SELECT id FROM draft_revisions WHERE draft_id = ? ORDER BY id LIMIT 1').get(t.id);
  return rev ? D.restoreDraftRevision(t.id, draft(t).updatedAt, rev.id, userId) : { ok: false, message: 'no revision' };
};
const review = (userId, t, action) => (action === 'submit' ? R.submitForReview(t.id, draft(t).updatedAt, userId, 'test') : R.changeReview(t.id, draft(t).updatedAt, userId, action, 'test', 'Synthetic note'));
const schedule = (userId, t) => S.scheduleDraft(t.id, draft(t).updatedAt, userId, Date.now() + 3600_000, 'test');

/** Issue #180: assign, set and clear a due date, add and delete a note. None of it may touch the draft itself. */
function workSteps(t) {
  const rest = () => {
    const row = db.prepare('SELECT * FROM drafts WHERE id = ?').get(t.id);
    for (const k of ['assignee_id', 'assigned_by', 'assigned_at', 'due_date', 'work_version']) delete row[k];
    return JSON.stringify([row, db.prepare('SELECT COUNT(*) n FROM draft_revisions WHERE draft_id = ?').get(t.id).n, story(t)]);
  };
  const before = rest();
  const version = () => db.prepare('SELECT work_version v FROM drafts WHERE id = ?').get(t.id).v;
  const done = [W.setWork(t.id, editor, version(), editor, '2026-12-01', 'test'), W.setWork(t.id, editor, version(), null, '', 'test'), W.addNote(t.id, t.owner ?? editor, 'Synthetic note', 'test')];
  const note = db.prepare('SELECT MAX(id) id FROM draft_notes WHERE draft_id = ?').get(t.id).id;
  if (note) done.push(W.deleteNote(t.id, t.owner ?? editor, note, 'test'));
  return { ok: done.some((r) => r.ok), moved: rest() !== before };
}

/** name -> { who: (t) => user id | null for the agent, scheduler and older image, run } */
const step = (who, run, extra = {}) => ({ who: typeof who === 'function' ? who : () => who, run, ...extra });
const OWNER = (t) => t.owner;
const STEPS = {
  'writer edits': step(OWNER, (t) => edit(t.owner, t), { content: true }),
  'writer moves': step(OWNER, (t) => move(t.owner, t), { content: true }),
  'writer uploads': step(OWNER, (t) => upload(t.owner, t), { content: true }),
  'writer restores a revision': step(OWNER, (t) => restoreRevision(t.owner, t), { content: true }),
  'writer bulk edits': step(OWNER, (t) => bulk(t.owner, t), { content: true, bulk: true }),
  'writer submits': step(OWNER, (t) => review(t.owner, t, 'submit')),
  'writer withdraws': step(OWNER, (t) => review(t.owner, t, 'withdraw')),
  'writer approves': step(OWNER, (t) => review(t.owner, t, 'approve')),
  'writer publishes': step(OWNER, (t) => B.publishDraftItem(t.id, draft(t).updatedAt, t.owner, 'test'), { publish: true }),
  'section editor approves': step(inside, (t) => review(inside, t, 'approve')),
  'section editor requests changes': step(inside, (t) => review(inside, t, 'request_changes')),
  'section editor edits': step(inside, (t) => edit(inside, t), { content: true }),
  'section editor moves': step(inside, (t) => move(inside, t), { content: true }),
  'section editor schedules': step(inside, (t) => schedule(inside, t)),
  'section editor publishes': step(inside, (t) => B.publishDraftItem(t.id, draft(t).updatedAt, inside, 'test'), { publish: true }),
  'section editor bulk edits': step(inside, (t) => bulk(inside, t), { content: true, bulk: true }),
  'Editor bulk edits': step(editor, (t) => bulk(editor, t), { content: true, bulk: true }),
  'agent reopens': step(null, (t) => {
    const d = draft(t);
    if (d.status !== 'published' || !d.slug) return { ok: false, message: 'not published' };
    const raw = JSON.stringify({ slug: d.slug, requestId: `synthetic-rule-${++serial}`, changes: { title: `Synthetic agent reopen ${++t.n}` } });
    AR.reopenAgentStory(AR.parseAgentReopen(JSON.parse(raw), raw), 'test');
    return { ok: true };
  }, { content: true }),
  'Studio publishes': step(null, async (t) => {
    const d = draft(t);
    if (!d.slug) return { ok: false, message: 'no story' };
    await P.publishStudioStories([{ ref: 'synthetic', slug: d.slug, title: `Synthetic Studio ${++t.n}`, dek: '', section: d.section, area: d.area || undefined, author: 'Synthetic Author', date: '2026-10-01', photoCredit: '', photoLayout: 'one', leadAlt: '', body: BODY, photos: [] }]);
    return { ok: true };
  }, { content: true, studio: true }),
  'work information changes': step(editor, (t) => workSteps(t)),
  'Editor approves': step(editor, (t) => review(editor, t, 'approve')),
  'Editor moves': step(editor, (t) => move(editor, t), { content: true }),
  'Editor rejects and restores': step(editor, (t) => {
    const r = B.rejectDraftItem(t.id, draft(t).updatedAt, editor, '', 'test');
    return r.ok ? D.restoreDraft(t.id, draft(t).updatedAt, editor) : r;
  }),
  'Editor unpublishes': step(editor, (t) => (draft(t).slug ? B.unpublishStoryItem(draft(t).slug, editor, 'test') : { ok: false, message: 'not live' })),
  'Editor reopens': step(editor, (t) => {
    const d = draft(t);
    if (d.status !== 'published') return { ok: false, message: 'not published' };
    const s = P.loadStory(d.slug);
    D.reloadDraftFromStory(t.id, editor, s.fields, s.photos);
    return { ok: true };
  }),
  'agent sends an update': step(null, (t) => {
    if (t.kind !== 'agent') return { ok: false, message: 'not an agent draft' };
    return D.upsertAgentDraft(G.parseAgentStory({ title: `Synthetic agent update ${++t.n}`, body: BODY, section: 'news', sourceUrl: t.url }));
  }, { content: true }),
  'an older image saves': step(null, (t) => {
    // What code that knows nothing of the review step does: change the content and move the version.
    const r = db.prepare("UPDATE drafts SET title = title || ' old', updated_at = updated_at + 1 WHERE id = ? AND status IN ('new', 'in_review')").run(t.id);
    return { ok: Number(r.changes) === 1 };
  }, { content: true, oldImage: true }),
  'time passes (scheduler)': step(null, async (t) => {
    if (!db.prepare("SELECT 1 FROM drafts WHERE id = ? AND publish_at IS NOT NULL AND status IN ('new', 'in_review')").get(t.id)) return { ok: false, message: 'not scheduled' };
    db.prepare('UPDATE drafts SET publish_at = ? WHERE id = ?').run(Date.now() - 1000, t.id);
    await S.runDueScheduledPublishes();
    return draft(t).status === 'published' ? { ok: true } : { ok: false, message: draft(t).publishError };
  }, { scheduler: true }),
};

/** Run a sequence on a fresh draft. Returns null (fine), { stop: true } (nothing happened) or { broken }. */
async function play(kind, names) {
  const t = fixture(kind);
  const model = { approved: null, writerSinceSchedule: false };
  for (const [i, name] of names.entries()) {
    const s = STEPS[name];
    const userId = s.who(t);
    const d0 = draft(t), it = item(t);
    const before = { fp: fingerprint(t), state: d0.reviewState, status: d0.status, section: d0.section, scheduled: it.scheduled, publishAt: d0.publishAt, story: story(t), reviewer: isReviewer(userId, d0.section), row: JSON.stringify(db.prepare('SELECT * FROM drafts WHERE id = ?').get(t.id)) };
    let r;
    try { r = await s.run(t); } catch (err) { r = { ok: false, message: err.message }; }
    const d = draft(t), fp = fingerprint(t), changed = fp !== before.fp;
    const broken = (why) => ({ broken: `after "${name}": ${why}` });
    if (r.moved) return broken('assigning, a due date or a note changed the draft');
    // (b) A writer (or anyone who may not publish it) never changes content while it is with a reviewer or scheduled.
    if (userId !== null && !before.reviewer && (before.state === 'submitted' || before.state === 'approved' || before.scheduled) && changed) return broken('a writer changed content while it was submitted, approved or scheduled');
    if (userId !== null && !before.reviewer && r.ok && (name === 'writer approves' || name === 'writer publishes')) return broken('a writer approved or published');
    // (a) Approval describes exactly what is there.
    if (r.ok && name.endsWith('approves')) {
      if (d.reviewState !== 'approved') return broken('approve did not approve');
      if (d.publishAt !== before.publishAt || d.status !== before.status) return broken('approve scheduled or published');
      model.approved = fp;
    } else if (changed && before.state === 'approved' && before.reviewer && d.section === before.section && s.content) model.approved = fp;
    if (d.reviewState === 'approved' && D.isEditable(d) && fp !== model.approved) return broken('approved content is not what was approved');
    // (c) Publishing is always a decision of someone who may publish it.
    if (story(t) !== before.story && name !== 'Editor unpublishes') {
      if (s.scheduler) { if (model.writerSinceSchedule) return broken('a scheduled publish ran after a writer changed the draft'); }
      else if (!(s.studio || ((s.publish || s.bulk) && before.reviewer && r.ok))) return broken('the story changed without a publisher deciding');
    }
    if (name === 'section editor schedules' && r.ok) model.writerSinceSchedule = false;
    else if (before.publishAt !== null && userId !== null && !before.reviewer && changed) model.writerSinceSchedule = true;
    // Housekeeping of the step itself.
    if (r.ok && name === 'section editor requests changes' && (d.publishAt !== null || d.reviewState !== 'changes' || !d.reviewNote)) return broken('request changes kept a schedule, or lost the note');
    if (D.isEditable(d) && d.reviewState !== 'changes' && d.reviewNote) return broken('a note outlived "changes requested"');
    if (d.status === 'published' && before.status !== 'published' && (d.reviewNote || d.reviewState !== 'draft')) return broken(`a published draft is ${d.reviewState}`);
    if (r.ok && (name === 'Editor rejects and restores' || (name === 'Editor unpublishes' && before.status === 'published')) && d.reviewState !== 'submitted') return broken(`expected submitted, got ${d.reviewState}`);
    if (r.ok && name === 'Editor reopens' && d.reviewState !== 'draft') return broken('a person’s reopen is not a draft');
    if (r.ok && name === 'agent reopens' && d.reviewState !== 'submitted') return broken('the agent’s reopen does not wait for review');
    if (r.ok && name === 'Studio publishes' && d.publishAt !== null) return broken('a schedule outlived a Studio publish');
    checks++;
    // A step that changed nothing adds no new situation to explore.
    if (i === names.length - 1 && JSON.stringify(db.prepare('SELECT * FROM drafts WHERE id = ?').get(t.id)) === before.row && story(t) === before.story) return { stop: true };
  }
  return { t, model };
}

/** Everything about a draft that the rules read, so two sequences that end alike are explored once. */
function situation({ t, model }) {
  const d = draft(t), row = db.prepare('SELECT review_state, updated_by, publish_at, publish_at_by, publish_fail_count, publish_error FROM drafts WHERE id = ?').get(t.id);
  const who = row.updated_by === null ? 'none' : row.updated_by === t.owner ? 'owner' : row.updated_by === editor ? 'editor' : 'inside';
  const first = db.prepare('SELECT payload FROM draft_revisions WHERE draft_id = ? ORDER BY id LIMIT 1').get(t.id);
  const live = d.slug ? db.prepare('SELECT status, section, featured FROM stories WHERE slug = ?').get(d.slug) : null;
  return JSON.stringify([d.status, row.review_state, d.reviewState, d.section, who, row.publish_at !== null, row.publish_fail_count, row.publish_error, d.studioOverwroteAt !== null,
    !!d.slug, live?.status, live?.section, fingerprint(t) === model.approved, model.writerSinceSchedule, first ? JSON.parse(first.payload).fields.section : null,
    D.listPhotos(t.id).length > 0, !!first, d.featured, live ? live.featured === 1 : null, row.publish_at_by === null ? null : row.publish_at_by === inside ? 'inside' : row.publish_at_by === editor ? 'editor' : 'other']);
}

let sequences = 0, broken = 0;
const failures = [], seen = new Map();
async function walk(kind, names) {
  for (const name of Object.keys(STEPS)) {
    if (failures.length >= 40) return;
    const next = [...names, name];
    const out = await play(kind, next);
    sequences++;
    if (out?.broken) { broken++; failures.push(`${kind}: ${next.join(' > ')}: ${out.broken}`); continue; }
    if (out?.stop || next.length >= DEPTH) continue;
    if (!EXHAUSTIVE) {
      const key = `${kind} ${situation(out)}`, left = DEPTH - next.length;
      if ((seen.get(key) ?? 0) >= left) continue;
      seen.set(key, left);
    }
    await walk(kind, next);
  }
}

try {
  for (const kind of process.env.KINDS.split(',')) {
    await walk(kind, []);
    console.log(`-- ${kind}: ${sequences} sequences so far, ${broken} broken`);
  }
  // Reached: the sequences really got to the situations the rules are about.
  const t = fixture('contributor');
  for (const n of ['writer submits', 'Editor approves', 'time passes (scheduler)', 'section editor edits']) await STEPS[n].run(t);
  check('a reviewer’s edit keeps an approval', draft(t).reviewState === 'approved', draft(t).reviewState);
  await STEPS['Editor moves'].run(t);
  check('moving an approved draft returns it to submitted', draft(t).reviewState === 'submitted', draft(t).reviewState);
} catch (err) {
  fails++;
  console.log('FAIL  test crashed', err);
} finally {
  await vite.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
for (const f of failures.slice(0, 25)) console.log('FAIL  ' + f);
console.log(`${sequences} sequences, ${checks} checks, ${fails + broken} failed`);
process.exit(fails || broken || sequences < 100 ? 1 : 0);
