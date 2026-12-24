#!/usr/bin/env node
// Issue #178, the Featured rule, table-driven: every sequence of up to four steps by an Editor (who may set Featured) and y,
// a section editor (who may not), on one story, calling the app's own shared functions (loaded through Vite; no server).
// After every step the story row's value, which is what is live whenever the story is live, must equal the last decision
// made by someone with the right: an Editor's change on the draft while the story is off the site, or an Editor's bulk edit
// of the live story. A change on the draft of a live story stays pending. Nothing y does changes Featured anywhere.
// Throwaway DATA_DIR, synthetic data only, no network.
// An Editor who unpublishes applies the Featured choice pending on the draft, so publishing again cannot lose it.
//   node scripts/test-featured-rule.mjs        # from the repo root; DEPTH (default 4)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';

const ROOT = process.cwd();
const DEPTH = Number(process.env.DEPTH || 4);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-featured-'));
process.env.DATA_DIR = scratch;
for (const k of ['GDRIVE_SERVICE_ACCOUNT_JSON', 'GDRIVE_FOLDER_ID', 'RESEND_API_KEY', 'DISCORD_WEBHOOK_URL']) delete process.env[k];

// The accounts, and the adoption marked done (there is no built content here to adopt).
const setup = openDatabase(scratch);
runMigrations(setup, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
const now = Date.now();
const user = (name, role, access) => Number(setup.prepare("INSERT INTO users (email, name, role, access, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)").run(`${name}@synthetic.invalid`, name, role, access, now, now).lastInsertRowid);
const editor = user('editor', 'editor', 'full');
const y = user('y', 'editor', 'section');
setup.prepare("INSERT INTO user_sections (user_id, section) VALUES (?, 'youth')").run(y);
setup.prepare("INSERT INTO app_state (key, value, updated_at) VALUES ('git_adopted_at', ?, ?)").run(String(now), now);
setup.close();

const vite = await createServer({
  configFile: false, root: ROOT, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true },
  plugins: [{ name: 'no-content', resolveId: (id) => (id === 'astro:content' ? '\0no-content' : null), load: (id) => (id === '\0no-content' ? 'export const getCollection = async () => [];' : null) }],
});
const load = (name) => vite.ssrLoadModule(`/src/lib/${name}.ts`);
const G = await load('agent'), A = await load('agent-reopen');
const D = await load('drafts'), B = await load('bulk-actions'), E = await load('bulk-edit'), P = await load('story-publish'), S = await load('scheduled-publish');
const db = (await load('db/index')).getDb();

let serial = 0, fails = 0, checks = 0, sequences = 0;
const failures = [];

async function story(initial) {
  serial++;
  const id = D.createDraft({ source: 'editor', userId: editor, fields: { title: `Synthetic featured ${serial}`, section: 'youth', area: 'youth', author: 'Synthetic Author', date: '2026-10-01', body: 'Synthetic body text for the featured rule, long enough to be published.', featured: initial === 1 } });
  const r = await B.publishDraftItem(id, D.getDraft(id).updatedAt, editor, 'test');
  if (!r.ok) throw new Error(`fixture publish failed: ${r.code}`);
  // `changer`: who last changed the draft, tracked by the test itself (issue #179 review: unpublish judges that person).
  return { id, slug: r.slug, day: 1, changer: 'editor' };
}
const row = (t) => db.prepare('SELECT featured, status FROM stories WHERE slug = ?').get(t.slug);
const live = (t) => row(t).status === 'live';
const draft = (t) => D.getDraft(t.id);
const open = (t) => D.isEditable(draft(t));
const nextDate = (t) => `2026-10-${String(++t.day).padStart(2, '0')}`;

// Each step: may it be taken now, and take it. `expected` is updated only by someone with the right.
const editorSave = (v) => ({
  can: (t) => open(t),
  run: (t, state) => {
    const d = draft(t);
    // Off the site, an Editor's save is a decision about the story whether or not the checkbox moved (issue #179 follow-up).
    if (!live(t)) state.expected = v;
    return D.saveDraft(t.id, d.updatedAt, { ...d, featured: v === 1 }, new Map(), editor);
  },
});
const editorBulk = (v) => ({
  can: (t) => live(t) && !open(t),
  run: (t, state) => { state.expected = v; return E.editStoryItem(t.slug, { featured: v === 1 }, editor, 'test'); },
});
let reopens = 0;
/** The AI agent reopens the live story with a Featured choice of its own. */
const agentReopen = (v) => ({
  agent: true, can: (t) => live(t) && draft(t).status === 'published',
  run: (t) => {
    const raw = JSON.stringify({ slug: t.slug, requestId: `synthetic-featured-${++reopens}`, changes: { featured: v === 1 } });
    A.reopenAgentStory(A.parseAgentReopen(JSON.parse(raw), raw), 'test');
    return { ok: true };
  },
});
const STEPS = {
  'agent reopens, featured on': agentReopen(1),
  'agent reopens, featured off': agentReopen(0),
  'Editor sets': editorSave(1),
  'Editor clears': editorSave(0),
  'Editor bulk sets': editorBulk(1),
  'Editor bulk clears': editorBulk(0),
  'y opens': {
    y: true, can: (t) => live(t) && !open(t),
    run: (t) => { const s = P.loadStory(t.slug); D.reloadDraftFromStory(t.id, y, s.fields, s.photos); return { ok: true }; },
  },
  'y rejects': { y: true, can: (t) => open(t), run: (t) => B.rejectDraftItem(t.id, draft(t).updatedAt, y, '', 'test') },
  'y restores': { y: true, can: (t) => draft(t).status === 'rejected', run: (t) => D.restoreDraft(t.id, draft(t).updatedAt, y) },
  'y unpublishes': { y: true, can: (t) => live(t), run: (t) => B.unpublishStoryItem(t.slug, y, 'test') },
  'y publishes': { y: true, can: (t) => open(t), run: (t) => B.publishDraftItem(t.id, draft(t).updatedAt, y, 'test') },
  // An Editor taking the story down applies the choice still pending on its draft; a rejected draft's is not pending.
  'Editor unpublishes': {
    can: (t) => live(t),
    run: (t, state) => {
      if (draft(t).status !== 'rejected' && t.changer === 'editor') state.expected = draft(t).featured ? 1 : 0;
      return B.unpublishStoryItem(t.slug, editor, 'test');
    },
  },
  'y bulk edits a date': { y: true, can: (t) => live(t) && !open(t), run: (t) => E.editStoryItem(t.slug, { date: nextDate(t) }, y, 'test') },
  'scheduled publish by y': {
    y: true, can: (t) => open(t),
    run: async (t) => {
      const r = S.scheduleDraft(t.id, draft(t).updatedAt, y, Date.now() + 3600_000, 'test');
      if (!r.ok) return r;
      db.prepare('UPDATE drafts SET publish_at = ? WHERE id = ?').run(Date.now() - 1000, t.id);
      await S.runDueScheduledPublishes();
      return draft(t).status === 'published' ? { ok: true } : { ok: false, message: draft(t).publishError };
    },
  },
};

/** Run a sequence on a fresh story; returns the first broken rule, or null. */
async function play(initial, names) {
  const t = await story(initial);
  const state = { expected: initial };
  for (const [i, name] of names.entries()) {
    const step = STEPS[name];
    if (!step.can(t)) return { skip: i };
    const before = draft(t).featured;
    const r = await step.run(t, state);
    checks++;
    // A live bulk edit and a review step leave a draft's last changer alone.
    if (step.agent) t.changer = 'agent';
    else if (!name.includes('bulk')) t.changer = step.y ? 'y' : 'editor';
    if (!r.ok) return { broken: `${name} did not run: ${r.code ?? r.reason ?? r.message}` };
    if (row(t).featured !== state.expected) return { broken: `after "${name}" the story is Featured ${row(t).featured}, the last decision was ${state.expected}` };
    if (step.y && draft(t).featured !== before) return { broken: `"${name}" changed the draft's Featured` };
  }
  return null;
}

/** Depth first over the steps that apply; a sequence that already broke is not extended. */
async function walk(initial, names) {
  for (const name of Object.keys(STEPS)) {
    const next = [...names, name];
    const out = await play(initial, next);
    if (out?.skip !== undefined) continue;
    sequences++;
    if (out?.broken) { fails++; failures.push(`start ${initial}: ${next.join(' > ')}: ${out.broken}`); continue; }
    if (next.length < DEPTH) await walk(initial, next);
  }
}

try {
  for (const initial of [0, 1]) {
    await walk(initial, []);
    console.log(`-- start Featured ${initial}: ${sequences} sequences so far, ${fails} broken`);
  }
} catch (err) {
  fails++;
  console.log('FAIL  test crashed', err);
} finally {
  await vite.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
for (const f of failures.slice(0, 25)) console.log('FAIL  ' + f);
console.log(`${sequences} sequences (${checks} steps), ${fails} failed`);
process.exit(fails || sequences < 100 ? 1 : 0);
