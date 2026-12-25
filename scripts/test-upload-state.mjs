#!/usr/bin/env node
// The photo upload's state machine (issue #222) through every order of events: saves, uploads of the same and of other
// files, every answer, and errors thrown, in any order. No browser and no server: `node scripts/test-upload-state.mjs`
// (DEPTH=n, default 7).
import assert from 'node:assert/strict';
import { createUploads } from '../src/lib/upload-state.ts';

const DEPTH = Number(process.env.DEPTH || 7);
const ANSWERS = ['arrived', 'arrived, cards fail', 'not', 'refused', 'unknown', 'throws'];
const turn = () => new Promise((resolve) => setImmediate(resolve));

/** Runs one script of choices. Returns how many choices were open at its end (0: nothing more to try). */
async function play(choices) {
  const log = [];
  /** Requests that are out and not yet answered. */
  const out = [];
  const sent = new Map(); // id -> { files, asked, arrived, taken, shown }
  const listed = new Set(); // photo ids in the story
  let version = 1, ids = 0, showFails = false, pauses = 0;
  const request = (kind, sentOne) => new Promise((resolve, reject) => out.push({ kind, sent: sentOne, resolve, reject }));
  const uploads = createUploads({
    ask: (one) => request('ask', one),
    take: (updatedAt, one) => { sent.get(one.id).taken++; if (version === Number(one.version)) version = updatedAt; },
    show: async (photos) => { for (const p of photos) listed.add(p); if (showFails) { sent.get(photos[0].slice(2)).shown++; throw new Error('cards'); } sent.get(photos[0].slice(2)).shown++; },
    has: (photos) => photos.every((p) => listed.has(p)),
    pause: async () => { pauses++; },
    asking: () => log.push('asking'),
    decided: (o) => log.push(`decided ${o.was}`),
  });
  /** Everyone who is waiting. */
  const waiters = [];
  const wait = (name, promise) => {
    const w = { name, done: false, value: null };
    waiters.push(w);
    promise.then((value) => { w.done = true; w.value = value; }, (error) => { w.done = true; w.value = { was: `REJECTED ${error.message}` }; });
  };
  const save = () => wait('save', uploads.settle());
  const upload = (files) => wait(`upload ${files}`, uploads.upload(files, async () => {
    // Saving first, as the page does: it waits for whatever is in the way.
    const before = await uploads.settle();
    if (before.was === 'unknown') return null;
    const one = { id: `${++ids}`, version: String(version), files };
    return { sent: one, post: () => {
      // The same files are never sent while nobody knows what became of them.
      assert(![...sent.values()].some((s) => s.files === files && s.unresolved), `${files} sent again while unknown`);
      sent.set(one.id, { files, unresolved: false, taken: 0, shown: 0 });
      return request('send', one);
    } };
  }));

  const open = () => {
    const list = [['save'], ['upload', 'A'], ['upload', 'B']];
    for (let i = 0; i < out.length; i++) for (const answer of ANSWERS) list.push(['answer', i, answer]);
    return list;
  };
  const answer = (i, how) => {
    const [r] = out.splice(i, 1);
    const record = sent.get(r.sent.id);
    record.unresolved = how === 'throws' || how === 'unknown';
    showFails = how === 'arrived, cards fail';
    if (how === 'throws') return r.reject(new Error('net'));
    if (how.startsWith('arrived')) { return r.resolve({ was: 'arrived', photos: [`p:${r.sent.id}`], updatedAt: Number(r.sent.version) + 1 }); }
    if (how === 'not') return r.resolve({ was: 'not', updatedAt: Number(r.sent.version) + 1 });
    return r.resolve(how === 'refused' ? { was: 'refused', message: 'no' } : { was: 'unknown' });
  };
  const check = (script) => {
    const why = () => `after ${JSON.stringify(script)} (state ${uploads.state()}, out ${out.map((r) => r.kind)}, waiting ${waiters.filter((w) => !w.done).map((w) => w.name)})`;
    assert(out.length <= 1, `two requests at once ${why()}`);
    assert(!waiters.some((w) => w.value?.was?.startsWith('REJECTED')), `a promise rejected ${why()}`);
    for (const s of sent.values()) {
      assert(s.taken <= 1, `a version taken twice ${why()}`);
      assert(s.shown <= 1, `photos shown twice ${why()}`);
      if (s.shown) assert(s.taken === 1, `photos shown without their version ${why()}`);
    }
    // Nobody waits unless a request is out: that would be a save that never happens and never says so.
    if (!out.length) assert(waiters.every((w) => w.done), `someone waits for nothing ${why()}`);
    if (uploads.state() === 'sending') assert(out.length === 1 || waiters.some((w) => !w.done), `stuck sending ${why()}`);
    if (!out.length) assert(uploads.state() !== 'sending', `stuck sending ${why()}`);
    // A save told that nothing is in the way, with an upload unknown or on its way, would be refused by the site.
    assert.equal(uploads.pending(), out.length > 0 || uploads.state() === 'unknown', `pending is wrong ${why()}`);
  };

  const script = [];
  for (const [step, choice] of choices.entries()) {
    const list = open();
    const [kind, a, b] = list[choice];
    script.push(b ? `${kind} ${b}` : a === undefined ? kind : `${kind} ${a}`);
    if (kind === 'save') save();
    else if (kind === 'upload') upload(a);
    else answer(a, b);
    await turn(); await turn();
    check(script);
    void step;
  }
  const still = open().length;
  // Whatever was left out is answered: everyone gets an answer in the end.
  for (let i = 0; out.length && i < 40; i++) { answer(0, i % 2 ? 'arrived' : 'unknown'); await turn(); await turn(); check([...script, 'then answered']); }
  await turn(); await turn();
  assert(waiters.every((w) => w.done), `left waiting after ${JSON.stringify(script)}`);
  return still;
}

let runs = 0;
async function explore(prefix) {
  const open = await play(prefix);
  runs++;
  if (prefix.length >= DEPTH) return;
  for (let i = 0; i < open; i++) await explore([...prefix, i]);
}
await explore([]);
console.log(`PASS every order of up to ${DEPTH} events (${runs} runs): one request at a time, nobody left waiting, no version taken twice`);

// A few stories told in full.
const fixed = (answers) => {
  const seen = [];
  const uploads = createUploads({
    ask: async (s) => { seen.push(`ask ${s.id}`); return answers.shift(); }, take: (v) => seen.push(`take ${v}`), show: async (p) => { seen.push(`show ${p}`); },
    has: () => true, pause: async () => {}, asking: () => seen.push('asking'), decided: (o) => seen.push(`decided ${o.was}`),
  });
  const send = (files, id, answer) => uploads.upload(files, async () => ({ sent: { id, version: '1', files }, post: async () => { seen.push(`send ${id}`); return answer; } }));
  return { uploads, seen, send };
};
const unknown = { was: 'unknown' }, arrived = { was: 'arrived', photos: ['p'], updatedAt: 2 };
{
  const t = fixed([unknown, unknown, unknown, arrived]);
  assert.equal((await t.send('A', '1', unknown)).was, 'unknown');
  assert.equal(t.uploads.state(), 'unknown');
  // A save and the same files at the same moment share one question.
  const [a, b] = await Promise.all([t.uploads.settle(), t.send('A', '2', arrived)]);
  assert.deepEqual([a.was, b.was, t.uploads.state()], ['arrived', 'arrived', 'none']);
  assert.deepEqual(t.seen, ['send 1', 'asking', 'ask 1', 'ask 1', 'ask 1', 'ask 1', 'take 2', 'show p', 'decided arrived']);
  console.log('PASS a save and the same files at once ask once, and nothing is sent again');
}
{
  const t = fixed([unknown, unknown, unknown, arrived]);
  await t.send('A', '1', unknown);
  await t.uploads.settle();
  assert.equal(t.uploads.state(), 'settled');
  assert.equal((await t.send('A', '2', arrived)).was, 'arrived');
  assert.equal(t.seen.filter((s) => s.startsWith('send')).length, 1);
  assert.equal((await t.send('A', '3', arrived)).was, 'arrived');
  assert.equal(t.seen.filter((s) => s.startsWith('send')).length, 2);
  console.log('PASS files found to have arrived are used once, and sent again only when added once more');
}
{
  const t = fixed([unknown, unknown, unknown, { was: 'not', updatedAt: 2 }]);
  await t.send('A', '1', unknown);
  assert.equal((await t.uploads.settle()).was, 'not');
  assert.deepEqual(t.seen.slice(-2), ['take 2', 'decided not']);
  assert.equal(t.uploads.pending(), false);
  console.log('PASS one that did not arrive frees the save, with the version that shut it out');
}
