// The editor and the data of the interactive parts: saving, refusing, the still page, poll votes and the previous release.
import fs from 'node:fs';
import path from 'node:path';
import { check, start, stop, get, post, normalize, delay, db, sessions, read, ROOT, BASE, OLD, PORT, BASE_ROOT } from '../motion-parts-fixture.mjs';
import { all, saveParts, partFields, KEYS, site, version, layoutForm, DIR } from './common.mjs';
import { PARTS_CSS_VERSION, PARTS_JS_VERSION } from '../../src/lib/interactive-parts.ts';
import { sha } from '../motion-parts-fixture.mjs';

const audits = (action) => db.prepare('SELECT target, detail FROM audit_log WHERE action=? ORDER BY id').all(action);
const votes = () => db.prepare('SELECT part_key, poll, choice, votes FROM poll_votes ORDER BY poll, choice').all();
const vote = async (fields, headers = {}) => {
  const res = await fetch(`${BASE}/api/poll`, { method: 'POST', headers: { origin: BASE, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', ...headers }, body: new URLSearchParams(fields) });
  const text = await res.text();
  return { status: res.status, text, headers: res.headers, body: (() => { try { return JSON.parse(text); } catch { return null; } })() };
};
const pollOf = (html) => /data-ip-poll="([0-9a-f]{16})"/.exec(html)?.[1];

export default async function data(browser) {
  const server = await site(browser, 'data');
  check('parts: the files’ versions are those of the files', sha(read('public/site-design/parts.css')).startsWith(PARTS_CSS_VERSION) && sha(read('public/site-design/parts.js')).startsWith(PARTS_JS_VERSION));
  check('parts: no React is installed or shipped', !/"react(-dom)?"/.test(read('package.json')) && !fs.readdirSync(path.join(ROOT, 'dist/client/_astro')).some((f) => /react/i.test(f)));
  const before = (await get('/')).text, pages = ['/news/', '/stories/sample-story/', '/features/', '/issues/1/', '/submit/', '/search/'];
  const others = new Map();
  for (const url of pages) others.set(url, (await get(url)).text);

  let r = await get('/admin/homepage', 'admin');
  check('editor: the interactive parts are offered under their own heading', /<h2[^>]*>Interactive<\/h2>/.test(r.text) && Object.keys(partFields()).every((t) => r.text.includes(`value="add-part:${t}"`)));
  for (const type of Object.keys(partFields())) {
    r = await post('/admin/homepage', await layoutForm([], 'admin', { action: `add-part:${type}` }), 'admin');
    check(`editor: adding ${type} shows its fields and saves nothing`, r.status === 200 && r.text.includes(`value="${type}"`) && !(await get('/')).text.includes('parts.js'), String(r.status));
  }
  for (const [name, type, fields, words] of [
    ['one answer', 'poll', { question: 'A sample question?', choices: 'Only one' }, 'at least two answers'],
    ['the same answer twice', 'poll', { question: 'A sample question?', choices: 'Yes\nYes' }, 'different'],
    ['a last day that is not a date', 'poll', { question: 'A sample question?', choices: 'Yes\nNo', closes: '2026-02-31' }, 'real date'],
    ['a quiz with no right answer', 'quiz', { 'qq.0': 'A sample question?', 'qa.0': 'Yes\nNo', 'qr.0': '' }, 'right one'],
    ['a timeline entry with no title', 'timeline', { 'when.0': '1999', 'title.0': '', 'words.0': 'Typed words that must stay.' }, 'both a date and a title'],
    ['a photo with no description', 'compare', { 'sha.0': partFields().compare['sha.0'], 'alt.0': '' }, 'describe'],
    ['an answer that is too long', 'poll', { question: 'A sample question?', choices: `Yes\n${'n'.repeat(101)}` }, 'at most 100'],
  ]) {
    r = await saveParts([[type, fields]]);
    const typed = Object.values(fields).filter((v) => v.length > 3 && !/^[0-9a-f]{64}$/.test(v)).every((v) => r.text.includes(v.split('\n')[0]));
    check(`editor: ${name} is refused with words, and what was typed stays`, r.status === 400 && r.text.includes(words) && typed && (await get('/')).text === before, `${r.status} ${typed}`);
  }
  check('editor: a contributor may not', (await post('/admin/homepage', await layoutForm(all(), 'contributor'), 'contributor')).status === 403);

  r = await saveParts();
  check('editor: all the parts save together', r.status === 200 && r.text.includes('saved'), `${r.status} ${/admin-error[^<]*>([^<]*)/.exec(r.text)?.[1]}`);
  let home = (await get('/')).text;
  check('page: the two files are linked once', home.split('/site-design/parts.css?v=').length === 2 && home.split('/site-design/parts.js?v=').length === 2 && /<script defer src="\/site-design\/parts\.js/.test(home));
  check('page: every part is in the server’s HTML', Object.keys(partFields()).every((t) => home.includes(`data-ip="${t}"`)), Object.keys(partFields()).filter((t) => !home.includes(`data-ip="${t}"`)).join());
  check('page: the still poll is a form that posts, the quiz has its answers in details, the map lists counts', /<form method="post" action="\/api\/poll">/.test(home) && home.includes('<details') && /data-placelist="0"/.test(home) && home.includes('Iowa') && home.includes('Missouri'));
  check('page: a comparison shows both photos, the magazine the issue', home.includes('A made-up view before the work.') && home.includes('A made-up view after the work.') && home.includes('Sample headline for the issue') === false && home.includes('See the whole issue'));
  for (const url of pages) check(`page: ${url} is unchanged and loads nothing new`, (await get(url)).text === others.get(url));

  /* ---- poll ---- */
  const poll = pollOf(home);
  r = await vote({ part: KEYS.poll, poll, choice: '1' });
  check('poll: a vote is counted and the totals come back', r.status === 200 && r.body.ok && JSON.stringify(r.body.totals) === '[0,1,0]' && r.headers.get('cache-control') === 'no-store' && !r.headers.get('set-cookie'));
  const stored = votes();
  check('poll: only the part, the wording, the choice and a number are stored', stored.length === 1 && Object.keys(stored[0]).join() === 'part_key,poll,choice,votes' && db.prepare('PRAGMA table_info(poll_votes)').all().length === 4 && !audits('poll.reset').length);
  r = await vote({ part: KEYS.poll, poll, choice: '1' }, { accept: 'text/html' });
  check('poll: without JavaScript the answer is a page with the result', r.status === 200 && r.text.includes('Your vote was counted') && r.text.includes('Music in worship: 100% (2)') && r.text.includes(`href="/#${KEYS.poll}"`));
  check('poll: the home page does not carry totals while open', !/ip-results/.test((await get('/')).text));
  const totals = await get(`/api/poll?part=${KEYS.poll}`);
  check('poll: totals come from an uncached address', totals.status === 200 && totals.headers.get('cache-control') === 'no-store' && JSON.parse(totals.text).totals.join() === '0,2,0');
  for (const [name, fields, status] of [['a choice that is not there', { part: KEYS.poll, poll, choice: '9' }, 400], ['no choice', { part: KEYS.poll, poll }, 400], ['an old wording', { part: KEYS.poll, poll: '0'.repeat(16), choice: '0' }, 409], ['a part that is not a poll', { part: KEYS.quiz, poll, choice: '0' }, 404], ['a part that does not exist', { part: 'part-nothing', poll, choice: '0' }, 404]]) {
    r = await vote(fields);
    check(`poll: ${name} is refused`, r.status === status && votes()[0].votes === 2, `${r.status} ${r.text}`);
  }
  check('poll: another site may not vote', (await vote({ part: KEYS.poll, poll, choice: '0' }, { origin: 'https://elsewhere.example' })).status === 403 && (await vote({ part: KEYS.poll, poll, choice: '0' }, { 'sec-fetch-site': 'cross-site' })).status === 403);
  // A new wording starts from zero; the old one comes back when it is put back.
  const fields = partFields();
  const changed = all().map(([t, f]) => [t, t === 'poll' ? { ...f, question: 'Which sample topic is next?' } : f]);
  await saveParts(changed);
  const next = pollOf((await get('/')).text);
  check('poll: a changed question starts a new count', next !== poll && JSON.parse((await get(`/api/poll?part=${KEYS.poll}`)).text).totals.join() === '0,0,0' && (await vote({ part: KEYS.poll, poll, choice: '0' })).status === 409);
  await saveParts();
  check('poll: the first wording still has its own count', JSON.parse((await get(`/api/poll?part=${KEYS.poll}`)).text).totals.join() === '0,2,0');
  // Closed.
  await saveParts(all().map(([t, f]) => [t, t === 'poll' ? { ...f, closes: '2020-01-01' } : f]));
  home = (await get('/')).text;
  check('poll: a closed poll shows the result and takes no votes', home.includes('This poll is closed. 2 votes.') && !home.includes('action="/api/poll"') && (await vote({ part: KEYS.poll, poll, choice: '0' })).status === 409);
  // Reset, with its second press.
  const form = await layoutForm(all(), 'admin');
  const at = Object.keys(form).find((k) => form[k] === 'poll' && k.endsWith('.type')).split('.')[1];
  r = await post('/admin/homepage', { ...form, action: `poll-reset:${at}` }, 'admin');
  check('reset: the first press only asks', r.status === 200 && r.text.includes('Yes, reset the votes') && votes()[0]?.votes === 2 && r.text.includes('Votes so far: 2'));
  r = await post('/admin/homepage', { ...form, action: `poll-reset-yes:${at}` }, 'contributor');
  check('reset: a contributor may not', r.status === 403 && votes()[0]?.votes === 2);
  r = await post('/admin/homepage', { ...form, action: `poll-reset-yes:${at}` }, 'admin');
  const entry = audits('poll.reset').at(-1);
  check('reset: the second press clears the votes and records ids only', r.status === 200 && !votes().length && entry?.target === `homepage-part:${KEYS.poll}` && !/sample|topic/i.test(JSON.stringify(entry)));
  check('reset: the page shows it at once', (await get('/')).text.includes('This poll is closed. 0 votes.'));
  await saveParts();

  /* ---- the previous release on the same database ---- */
  if (fs.existsSync(path.join(BASE_ROOT, 'dist/server/entry.mjs'))) {
    const stored = () => db.prepare('SELECT blocks FROM homepage_layout').get().blocks;
    const parts = () => JSON.parse(stored()).filter((b) => b.part).map((b) => JSON.stringify(b.part)).sort().join();
    const had = parts();
    await vote({ part: KEYS.poll, poll, choice: '2' });
    const old = start(BASE_ROOT, PORT + 1, DIR, 'previous');
    await old.ready;
    const seen = await get('/', undefined, OLD), editor = await get('/admin/homepage', 'admin', OLD);
    check('rollback: the previous release shows its home page without the parts', seen.status === 200 && editor.status === 200 && !seen.text.includes('data-ip') && (await get('/api/poll?part=x', undefined, OLD)).status === 404);
    const out = { version: /name="version" value="(\d+)"/.exec(editor.text)[1], page_user: String(sessions.admin.id), design: 'classic', action: 'save' };
    for (const m of editor.text.matchAll(/name="key\.(\d+)" value="([^"]+)"/g)) { out[`key.${m[1]}`] = m[2]; out[`visible.${m[1]}`] = 'on'; }
    for (const m of editor.text.matchAll(/name="section\.(\d+)"[\s\S]*?<option value="([^"]+)" selected/g)) out[`section.${m[1]}`] = m[2];
    const saved = await post('/admin/homepage', out, 'admin', OLD);
    check('rollback: saving there keeps every part', saved.status === 200 && parts() === had, `${saved.status} ${parts().length} ${had.length}`);
    await stop(old);
    await delay(1100);
    check('rollback: the votes are still there after updating again', votes().length === 1);
  }
  /* ---- taking the parts off again ---- */
  await saveParts([]);
  check('page: with the parts removed the home page is as before', normalize((await get('/')).text) === normalize(before));
  await stop(server);
}
