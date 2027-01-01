#!/usr/bin/env node
// Magazine story modules (issue #195): pull quote, fact box, timeline, Q&A. Rules, then the built server and a browser.
// Synthetic data only, in a throwaway DATA_DIR. npm run build first.
// [PORT=5550] [PLAYWRIGHT_ROOT=<folder>] [CHROMIUM_PATH=<browser>] [CHROMIUM_NO_SANDBOX=1] [AXE_JS=<axe.min.js>] [SHOTS=<folder>] node scripts/test-magazine-modules.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import {
  MAGAZINE_LIMITS as L, STORY_BLOCK_LIMIT, normalizeStoryBlocks, checkStoryBlockLength, countStoryBlocks, escapeStoryBlocks,
  unescapeStoryBlockPlainText, storyBlocksToMarkdown, lastMarkdownHeading,
} from '../src/lib/story-blocks.ts';
import { planInsert } from '../src/lib/block-drop.ts';
import { moduleWords } from '../src/lib/module-words.ts';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { findPlaywright } from './test-browser.mjs';
import { previewAnswer } from './preview-answer.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require_ = process.env.PLAYWRIGHT_ROOT ? createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json')) : createRequire(import.meta.url);
const { chromium } = findPlaywright('this suite') ?? process.exit(0);
const PORT = Number(process.env.PORT || 5550);
const BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-magazine-'));
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
if (shots) fs.mkdirSync(shots, { recursive: true });
let checks = 0;
const check = (label, condition, extra = '') => { assert.ok(condition, `${label} ${extra}`); checks++; console.log(`PASS ${label}`); };
const refuses = (label, blocks, pattern) => { assert.throws(() => normalizeStoryBlocks(blocks), pattern, label); checks++; console.log(`PASS ${label}`); };
const x = (n) => 'x'.repeat(n);

// ---- rules ----
const full = {
  pull: (text = 'Synthetic pull', attribution = 'Synthetic Name') => ({ id: 'p', type: 'pullquote', text, attribution }),
  fact: (items = ['One'], heading = 'Facts') => ({ id: 'f', type: 'factbox', heading, items }),
  time: (entries = [{ label: '1900', text: 'Began' }], heading = '') => ({ id: 't', type: 'timeline', heading, entries }),
  qa: (items = [{ question: 'Why?', answer: 'Because.' }]) => ({ id: 'q', type: 'qa', items }),
};
const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));
for (const [name, ok, bad, pattern] of [
  ['pull quote text', full.pull(x(L.pullText)), full.pull(x(L.pullText + 1)), /Pull quote must be text of at most 500/],
  ['pull quote name', full.pull('a', x(L.attribution)), full.pull('a', x(L.attribution + 1)), /Pull quote name/],
  ['fact box heading', full.fact(['a'], x(L.heading)), full.fact(['a'], x(L.heading + 1)), /Fact box heading/],
  ['fact box point', full.fact([x(L.factItem)]), full.fact([x(L.factItem + 1)]), /Fact box point 1/],
  ['fact box point count', full.fact(many(8, () => 'a')), full.fact(many(9, () => 'a')), /1 to 8/],
  ['fact box without points', full.fact(['']), full.fact([]), /1 to 8/],
  ['timeline label', full.time([{ label: x(L.entryLabel), text: '' }]), full.time([{ label: x(L.entryLabel + 1), text: '' }]), /Timeline entry 1 label/],
  ['timeline text', full.time([{ label: '', text: x(L.entryText) }]), full.time([{ label: '', text: x(L.entryText + 1) }]), /Timeline entry 1 text/],
  ['timeline heading', full.time(undefined, x(L.heading)), full.time(undefined, x(L.heading + 1)), /Timeline heading/],
  ['timeline entry count', full.time(many(20, () => ({ label: 'a', text: 'b' }))), full.time(many(21, () => ({ label: 'a', text: 'b' }))), /1 to 20/],
  ['question', full.qa([{ question: x(L.question), answer: '' }]), full.qa([{ question: x(L.question + 1), answer: '' }]), /Question 1/],
  ['answer', full.qa([{ question: '', answer: x(L.answer) }]), full.qa([{ question: '', answer: x(L.answer + 1) }]), /Answer 1/],
  ['pair count', full.qa(many(30, () => ({ question: 'a', answer: 'b' }))), full.qa(many(31, () => ({ question: 'a', answer: 'b' }))), /1 to 30/],
  ['wrong row shape', full.qa(), full.qa(['just a string']), /question and an answer/],
]) {
  check(`${name}: the limit is accepted and nothing is cut`, JSON.stringify(normalizeStoryBlocks([ok])[0]) === JSON.stringify(ok));
  refuses(`${name}: one over is refused with a clear message`, [bad], pattern);
}
check('a typed "<" stored as &lt; never pushes a field over its limit', normalizeStoryBlocks([full.fact([x(L.factItem - 1) + '&lt;'])]).length === 1);
refuses('alignment is not offered for magazine modules', [{ ...full.qa(), align: 'center' }], /alignment/);
// One module is one node whatever its rows (like a list), so a 30-pair Q&A stays usable; rows are capped and every character counts.
const bigQa = full.qa(many(30, (i) => ({ question: `Q${i}`, answer: 'a' })));
check('a 30-pair Q&A is one of the 60 modules', countStoryBlocks(normalizeStoryBlocks([bigQa])) === 1);
check('60 row modules are allowed', normalizeStoryBlocks(many(STORY_BLOCK_LIMIT, (i) => ({ ...full.qa(), id: `q${i}` }))).length === 60);
refuses('the 61st is refused', many(61, (i) => ({ ...full.qa(), id: `q${i}` })), /at most 60 modules/);
for (const [name, count, make] of [
  ['pull quote', 45, () => full.pull(x(500), '')], ['fact box', 12, () => full.fact(many(8, () => x(240)), '')],
  ['timeline', 2, () => full.time(many(20, () => ({ label: '', text: x(600) })))], ['Q&A', 3, () => full.qa(many(3, () => ({ question: '', answer: x(3000) })))],
]) {
  const blocks = normalizeStoryBlocks(many(count, (i) => ({ ...make(), id: `m${i}` })));
  assert.throws(() => checkStoryBlockLength(blocks), /20,000 characters/); checks++; console.log(`PASS ${name} text counts toward the 20,000 characters`);
}
const exact = (n) => [{ id: 'a', type: 'text', text: x(n - 3000 - 4) }, { id: 'q', type: 'qa', items: [{ question: '', answer: x(3000) }] }];
checkStoryBlockLength(exact(20000 - 0 + 2)); // "text\n\nanswer" is n - 4 + 2
assert.throws(() => checkStoryBlockLength(exact(20003)), /20,000/);
check('the 20,000 boundary is exact across modules', true);
const tooLong = planInsert(normalizeStoryBlocks([{ id: 'a', type: 'text', text: x(19999) }]), normalizeStoryBlocks([full.pull('more words', '')])[0], { parentId: null, column: 0, index: 1 });
check('dragging a module in cannot pass the character limit', tooLong.kind === 'error');

const EVIL = '<script>alert(1)</script><img src=x onerror=alert(2)> **not bold** [not](https://example.invalid/) & "q"';
const evil = [
  { id: 'p', type: 'pullquote', text: EVIL, attribution: '<b>name</b>' },
  { id: 's', type: 'section', content: [[{ id: 'f', type: 'factbox', heading: '<i>head</i>', items: ['<u>point</u>'] }], [{ id: 't', type: 'timeline', heading: '<em>when</em>', entries: [{ label: '<b>label</b>', text: '<svg onload=alert(3)>' }] }]] },
  { id: 'q', type: 'qa', items: [{ question: '<marquee>why</marquee>', answer: EVIL }] },
];
const escaped = escapeStoryBlocks(normalizeStoryBlocks(evil));
check('every new plain-text field is escaped on write, nested ones included', !JSON.stringify(escaped).includes('<'));
check('escaping twice changes nothing', JSON.stringify(escapeStoryBlocks(escaped)) === JSON.stringify(escaped));
check('unescaping returns exactly what was typed', JSON.stringify(unescapeStoryBlockPlainText(escaped)) === JSON.stringify(normalizeStoryBlocks(evil)));

const md = storyBlocksToMarkdown(normalizeStoryBlocks([
  full.pull('Line one', 'Name'), { ...full.fact(['Point A', ''], 'Facts'), id: 'f2' }, full.time([{ label: '1900', text: 'Began' }, { label: '', text: '- not a list' }], 'When'),
  full.qa([{ question: 'Why?', answer: '{{photo 1}}\n1. not numbered' }]),
]));
check('Markdown projection keeps all four readable', md.includes('> Line one\n>\n> — Name') && md.includes('## Facts\n\n- Point A') && md.includes('## When\n\n- **1900**: Began\n- \\- not a list') && md.includes('## Why?'), md);
check('projected answer lines cannot become photo markers or lists', md.includes('\\{\\{photo 1}}') && md.includes('1\\. not numbered'), md);
const levels = storyBlocksToMarkdown(normalizeStoryBlocks([{ id: 'h', type: 'heading', level: 3, text: 'Sub' }, full.qa()]));
check('projected headings sit under the heading above', levels.includes('#### Why?'), levels);
const empty = [{ id: 'p', type: 'pullquote', text: '', attribution: 'Only a name' }, { id: 'f', type: 'factbox', heading: '', items: [''] }, { id: 't', type: 'timeline', entries: [{ label: '', text: '' }] }, { id: 'q', type: 'qa', items: [{ question: ' ', answer: '' }] }];
check('new, unfilled modules are saveable and project nothing', storyBlocksToMarkdown(normalizeStoryBlocks(empty)) === '');

// ---- built server ----
const logs = [];
const AGENT = 'synthetic-magazine-agent-' + 'a'.repeat(40);
{ // Already "adopted": the built archive stories and photos are never loaded, so screenshots show synthetic content only.
  const seed = openDatabase(scratch);
  runMigrations(seed, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  seed.prepare('INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?)').run('git_adopted_at', new Date().toISOString(), Date.now());
  seed.close();
}
const server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
  HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-magazine-auth-' + 'x'.repeat(40),
  RESEND_API_KEY: '', EMAIL_API_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', PUBLISH_TOKEN: '', AGENT_API_TOKEN: AGENT, TURNSTILE_SECRET_KEY: '' } });
server.stdout.on('data', (d) => logs.push(String(d))); server.stderr.on('data', (d) => logs.push(String(d)));
let browser, db;
try {
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) { try { ready = (await fetch(BASE + '/admin/login')).status === 200; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  check('built server starts with a throwaway database', ready);
  db = new DatabaseSync(path.join(scratch, 'imconnected.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  const now = Date.now();
  const userId = Number(db.prepare("INSERT INTO users(email,name,role,status,created_at,updated_at) VALUES ('magazine-synthetic@example.invalid','Synthetic Editor','admin','active',?,?)").run(now, now).lastInsertRowid);
  const token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)').run(createHash('sha256').update(token).digest('hex'), userId, now, now, now + 3600_000);
  const cookie = `__Host-imc_session=${token}`;
  const post = (url, values) => { const form = new FormData(); for (const [k, v] of Object.entries(values)) form.set(k, String(v)); return fetch(BASE + url, { method: 'POST', headers: { Origin: BASE, Cookie: cookie }, body: form, redirect: 'manual' }); };
  const newDraft = async () => Number((await post('/api/admin/drafts/new', {})).headers.get('location').split('/').pop());
  const row = (id) => db.prepare('SELECT * FROM drafts WHERE id=?').get(id);
  const fields = (id, blocks, title) => ({ version: row(id).updated_at, title, author: 'Synthetic Editor', section: 'news', area: 'conference', date: new Date().toISOString().slice(0, 10), body: storyBlocksToMarkdown(blocks), photoLayout: 'one', storyBlocks: JSON.stringify(blocks) });

  const story = [
    { id: 'intro', type: 'text', text: 'This synthetic story shows the four magazine modules in one place, with enough words to publish it safely.' },
    { id: 'pull', type: 'pullquote', text: 'Synthetic pull words that repeat the story', attribution: 'Synthetic Speaker' },
    { id: 'fact', type: 'factbox', heading: 'At a glance', items: ['Synthetic point one', 'Synthetic point two', 'A much longer synthetic point that has to wrap onto several lines inside a narrow column on a phone'] },
    { id: 'head', type: 'heading', level: 2, text: 'A synthetic section' },
    { id: 'sec', type: 'section', content: [
      [{ id: 'time', type: 'timeline', heading: 'How it happened', entries: [{ label: 'Spring', text: 'A synthetic first step was taken.' }, { label: 'Summer', text: 'A synthetic second step followed.\nWith a second line.' }, { label: 'Autumn', text: 'It finished.' }] }],
      [{ id: 'sfact', type: 'factbox', heading: 'In a column', items: ['Short point'] }, { id: 'spull', type: 'pullquote', text: 'A column pull quote', attribution: '' }],
    ] },
    { id: 'qa', type: 'qa', items: [{ question: 'What is a synthetic question?', answer: 'A made-up one.\n\nWith a second paragraph.' }, { question: 'Who wrote it?', answer: 'Nobody real.' }] },
  ];
  const id = await newDraft();
  let r = await post(`/api/admin/drafts/${id}/save`, fields(id, story, 'Synthetic magazine modules'));
  check('all four save, top level and inside a two-column Section', r.status === 200, r.status === 200 ? '' : await r.text());
  r = await post(`/api/admin/drafts/${id}/save`, { ...fields(id, story, 'Too long'), storyBlocks: JSON.stringify([full.fact([x(241)])]) });
  check('the server refuses a too-long field with a clear message and keeps the draft', r.status === 400 && /Fact box point 1 must be text of at most 240/.test((await r.json()).error) && row(id).title === 'Synthetic magazine modules');

  // Hostile text in every new field, through save, preview, publish, feeds.
  const evilId = await newDraft();
  r = await post(`/api/admin/drafts/${evilId}/save`, fields(evilId, evil, 'Synthetic hostile modules'));
  check('hostile text saves as text', r.status === 200);
  const preview = await previewAnswer(await post(`/admin/drafts/${evilId}/preview`, fields(evilId, evil, 'Synthetic hostile modules')));
  const injected = /<(script|img|svg|marquee|b|i|u|em)[\s>]/i;
  const article = (html) => html.slice(html.indexOf('id="article-body"'), html.indexOf('</article>'));
  check('private preview shows it literally', !injected.test(preview.article.slice(preview.article.indexOf('id="article-body"'))) && preview.doc.includes('&lt;script&gt;alert(1)') && preview.doc.includes('&lt;marquee&gt;why') && preview.doc.includes('**not bold**'));
  check('preview carries the module styles', preview.doc.includes('.story-pullquote') && preview.doc.includes('.story-timeline'));
  const publish = async (draftId) => post(`/api/admin/drafts/${draftId}/publish`, { version: row(draftId).updated_at });
  r = await publish(evilId);
  const evilSlug = row(evilId).slug;
  check('hostile story publishes', r.status === 303 && !!evilSlug);
  const evilPage = await (await fetch(`${BASE}/stories/${evilSlug}/`)).text();
  check('story page shows every field literally', !injected.test(article(evilPage).replace(/<div[^>]*data-listen[\s\S]*?<\/details>/, '')) && ['&lt;script&gt;', '&lt;b&gt;name', '&lt;i&gt;head', '&lt;u&gt;point', '&lt;em&gt;when', '&lt;b&gt;label', '&lt;svg onload', '&lt;marquee&gt;'].every((s) => article(evilPage).includes(s)) && !article(evilPage).includes('&amp;lt;'));
  const feed = await (await fetch(BASE + '/stories.json')).json();
  const rss = await (await fetch(BASE + '/rss.xml')).text();
  const evilFeed = feed.stories.find((s) => s.title === 'Synthetic hostile modules');
  check('stories.json keeps version 1 and carries no tag in any module', feed.version === 1 && evilFeed.storyBlocks.length === 3 && !/<[a-z]/i.test(JSON.stringify(evilFeed.storyBlocks)) && !/<(script|img|svg|marquee)/i.test(evilFeed.body ?? ''));
  check('RSS has no injected markup', rss.includes('Synthetic hostile modules') && !/<(script|img|svg|marquee)/i.test(rss));

  // Publish, reopen, save unchanged, edit, republish.
  r = await publish(id);
  const slug = row(id).slug;
  check('the four-module story publishes', r.status === 303 && !!slug);
  const stored = () => db.prepare('SELECT story_blocks, body, rev FROM stories WHERE slug=?').get(slug);
  const evilStored = db.prepare('SELECT story_blocks FROM stories WHERE slug=?').get(evilSlug).story_blocks;
  const html = await (await fetch(`${BASE}/stories/${slug}/`)).text();
  const content = article(html);
  check('meaningful markup: figure pull quote, named aside with list, ordered timeline, question headings',
    /<figure class="story-module story-pullquote"[^>]*><blockquote><p>Synthetic pull words[^<]*<\/p><\/blockquote><figcaption>Synthetic Speaker<\/figcaption><\/figure>/.test(content)
    && /<aside class="story-module story-factbox" aria-labelledby="fact-fact"[^>]*><h2 id="fact-fact">At a glance<\/h2><ul><li>/.test(content)
    && /<ol role="list"><li><p class="story-timeline-label">Spring<\/p><p class="story-timeline-text">/.test(content) && !content.includes('<time')
    && /<div class="story-qa-pair"><h3>What is a synthetic question\?<\/h3><p>A made-up one\.<\/p><p>With a second paragraph\.<\/p>/.test(content));
  const headingLevels = [...html.slice(html.indexOf('<h1'), html.indexOf('</article>')).matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
  check('no heading level is skipped after the title or inside a Section', headingLevels[0] === 1 && headingLevels.every((n, i) => i === 0 || n <= headingLevels[i - 1] + 1), headingLevels.join());
  check('a pull quote with no name has no empty figcaption', /A column pull quote<\/p><\/blockquote><\/figure>/.test(content));
  const before = stored();
  r = await post('/api/admin/stories/edit', { slug });
  const reopened = () => JSON.parse(row(id).story_blocks);
  check('reopening gives back exactly what was typed', r.status === 303 && JSON.stringify(reopened()) === JSON.stringify(normalizeStoryBlocks(story)), row(id).story_blocks);
  r = await post(`/api/admin/drafts/${id}/save`, fields(id, reopened(), 'Synthetic magazine modules'));
  r = await publish(id);
  check('republishing unchanged leaves modules and text identical', r.status === 303 && stored().story_blocks === before.story_blocks && stored().body === before.body);
  await post('/api/admin/stories/edit', { slug: evilSlug });
  await post(`/api/admin/drafts/${evilId}/save`, fields(evilId, JSON.parse(row(evilId).story_blocks), 'Synthetic hostile modules'));
  await publish(evilId);
  check('no double escaping after reopen, edit and republish', db.prepare('SELECT story_blocks FROM stories WHERE slug=?').get(evilSlug).story_blocks === evilStored && !evilStored.includes('&amp;lt;'));
  // Heading levels across two-column Sections: the columns are read in order, on the page as in the Markdown projection.
  const h3 = { id: 'r', type: 'heading', level: 3, text: 'Right sub' };
  const fact = { id: 'lf', type: 'factbox', heading: 'Left fact', items: ['a'] };
  const columns = (left, right) => ({ id: 'sec', type: 'section', content: [left, right] });
  const cases = {
    'paragraph then fact box, H3 on the right': [columns([{ id: 'p1', type: 'text', text: 'Synthetic left paragraph, long enough for publishing this story.' }, fact], [h3])],
    'an H2 above the Section': [{ id: 'h', type: 'heading', level: 2, text: 'Above' }, columns([{ id: 'p1', type: 'text', text: 'Synthetic left paragraph, long enough for publishing this story.' }, fact], [h3, { id: 'rq', type: 'qa', items: [{ question: 'After?', answer: 'Yes.' }] }])],
    'a Markdown heading in the left paragraph': [columns([{ id: 'p1', type: 'text', text: '## Left markdown heading\n\nSynthetic left paragraph, long enough for publishing this story.' }, fact], [h3, { id: 'rq', type: 'qa', items: [{ question: 'After?', answer: 'Yes.' }] }])],
    'setext and fenced headings': [{ id: 'p1', type: 'text', text: 'Setext title\n------------\n\n```\n# not a heading\n```\n\n> ~~~\n> ### nor this\n> ~~~\n\n    ##### nor indented code\n\nSynthetic paragraph, long enough for publishing this story.' }, { id: 'q', type: 'qa', items: [{ question: 'After?', answer: 'Yes.' }] }],
  };
  const levelsOf = (markup) => [...markup.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
  const sandbox = await newDraft(); // never published: its preview renders whatever is posted
  let n = 0;
  for (const [name, blocks] of Object.entries(cases)) {
    const hid = await newDraft();
    let res = await post(`/api/admin/drafts/${hid}/save`, fields(hid, blocks, `Synthetic heading case ${++n}`));
    assert.equal(res.status, 200, await res.text());
    assert.equal((await publish(hid)).status, 303);
    const html2 = await (await fetch(`${BASE}/stories/${row(hid).slug}/`)).text();
    const body = article(html2);
    const pageLevels = levelsOf(body);
    // The projection is Markdown: render it on its own and compare the levels it produces with the page's.
    const md2 = storyBlocksToMarkdown(normalizeStoryBlocks(blocks));
    const shown = await previewAnswer(await post(`/admin/drafts/${sandbox}/preview`, fields(sandbox, [{ id: 't', type: 'text', text: md2 }], 'Synthetic sandbox')));
    const projected = levelsOf(shown.article.split('id="article-body"')[1]);
    check(`${name}: no level is skipped on the page`, [1, ...pageLevels].every((l, i, all) => i === 0 || l <= all[i - 1] + 1), pageLevels.join());
    check(`${name}: page levels equal the projection's`, pageLevels.join() === projected.join(), `${pageLevels} vs ${projected}`);
  }
  for (const [markdown, level] of [['# A', 1], ['A\n===', 1], ['A\n---', 2], ['text\n\n---', undefined], ['- item\n---', undefined], ['> quoted\n---', undefined], ['- ### In a list', 3], ['```\n## code\n```', undefined], ['~~~~\n```\n## still code\n~~~~', undefined], ['#no space', undefined]]) {
    assert.equal(lastMarkdownHeading(markdown), level, markdown);
    const rendered = levelsOf((await previewAnswer(await post(`/admin/drafts/${sandbox}/preview`, fields(sandbox, [{ id: 't', type: 'text', text: markdown }], 'Synthetic sandbox')))).article.split('id="article-body"')[1]);
    assert.equal(rendered.at(-1), level, `renderer: ${JSON.stringify(markdown)}`);
  }
  check('the heading scanner agrees with the renderer on setext, lists, quotes and fences', true);

  const lineStart = storyBlocksToMarkdown(normalizeStoryBlocks([full.qa([{ question: '', answer: 'Sum\n= four\n~ about' }])]));
  check('a leading = or ~ stays text in Markdown', lineStart === 'Sum\n\\= four\n\\~ about', JSON.stringify(lineStart));

  const search = await (await fetch(BASE + '/api/search?q=' + encodeURIComponent('made-up one'))).json();
  check('search finds answer text', search.ok !== false && JSON.stringify(search).includes(slug), JSON.stringify(search));

  // Revisions: change, then restore the earlier modules.
  await post('/api/admin/stories/edit', { slug });
  await post(`/api/admin/drafts/${id}/save`, fields(id, [story[0]], 'Synthetic magazine modules'));
  const revisions = (await (await fetch(`${BASE}/api/admin/drafts/${id}/revisions`, { headers: { Cookie: cookie } })).json()).revisions;
  r = await post(`/api/admin/drafts/${id}/revisions`, { version: row(id).updated_at, revisionId: revisions[0].id });
  check('restoring a revision brings the modules back exactly', r.status === 200 && JSON.stringify(JSON.parse(row(id).story_blocks)) === JSON.stringify(normalizeStoryBlocks(story)), row(id).story_blocks);
  await publish(id);

  // Saved layouts keep structure only.
  r = await post('/api/admin/layouts', { op: 'save', name: 'Synthetic magazine layout', blocks: JSON.stringify(story) });
  const layouts = (await (await fetch(BASE + '/api/admin/layouts', { headers: { Cookie: cookie } })).json()).layouts;
  const kinds = JSON.stringify(layouts[0]?.blocks);
  check('saved layouts keep the four kinds with empty fields and no words', r.status === 201 && ['pullquote', 'factbox', 'timeline', 'qa'].every((t) => kinds.includes(`"type":"${t}"`)) && !/Synthetic|Spring|column/i.test(kinds.replace(/layout-\d+/g, '')), kinds);

  // The agent cannot create modules, and reopening keeps them.
  const agent = async (endpoint, body) => { const res = await fetch(BASE + endpoint, { method: 'POST', headers: { Authorization: `Bearer ${AGENT}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, data: await res.json() }; };
  const live = stored();
  const reopen = await agent('/api/agent/stories/reopen', { slug, requestId: 'magazine-reopen-1', changes: { title: 'Synthetic magazine modules, updated' } });
  check('agent reopen preserves the modules exactly and leaves the live story alone', reopen.status === 201 && JSON.stringify(JSON.parse(row(id).story_blocks)) === JSON.stringify(normalizeStoryBlocks(story)) && stored().story_blocks === live.story_blocks, JSON.stringify(reopen));
  const made = await agent('/api/agent/stories', { sourceUrl: 'https://example.invalid/magazine', title: 'Synthetic agent story', body: 'A synthetic agent story body that is long enough to pass the lower limit of fifty characters.', storyBlocks: [full.qa()] });
  check('the agent cannot create modules', made.status >= 400 || (db.prepare('SELECT story_blocks FROM drafts WHERE id=?').get(made.data.id).story_blocks === '[]'), JSON.stringify(made));

  // ---- browser ----
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  const axe = async (page, where, include) => {
    if (!process.env.AXE_JS) return;
    await page.addScriptTag({ path: process.env.AXE_JS });
    const found = await page.evaluate(async (inc) => (await window.axe.run(inc ? { include: [inc] } : document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] })).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ')).slice(0, 4) })), include);
    check(`axe: ${where}`, found.length === 0, JSON.stringify(found));
  };
  const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    window.__spoken = [];
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [], addEventListener() {}, cancel() {}, resume() {}, pause() {}, speak(u) { window.__spoken.push(u.text); setTimeout(() => u.onend && u.onend({}), 0); } } });
  });
  for (const width of [360, 390, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${BASE}/stories/${slug}/`);
    const overflow = await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, ...[...document.querySelectorAll('.story-pullquote,.story-factbox,.story-timeline,.story-qa')].map((e) => e.scrollWidth - e.clientWidth)]);
    check(`story page fits at ${width}px`, overflow.every((n) => n <= 1), overflow.join());
    if (shots) await page.screenshot({ path: path.join(shots, `story-${width}.png`), fullPage: true });
    if (width === 390 || width === 1280) await axe(page, `story page at ${width}px`);
  }
  await page.locator('[data-listen-start]').click();
  await page.waitForFunction(() => document.querySelector('[data-listen-status]').textContent === 'Finished.');
  const spoken = (await page.evaluate(() => window.__spoken)).join(' | ');
  const order = ['At a glance', 'Synthetic point one', 'How it happened', 'Spring', 'A synthetic first step', 'In a column', 'What is a synthetic question?', 'A made-up one', 'Who wrote it?'].map((s) => spoken.indexOf(s));
  check('Listen reads fact box, timeline and Q&A in order', order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])), spoken);
  check('Listen skips pull quotes and their names', !/Synthetic pull words|Synthetic Speaker|A column pull quote/.test(spoken), spoken);
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize({ width: 794, height: 1100 });
  check('print keeps the modules together', await page.evaluate(() => [...document.querySelectorAll('.story-pullquote,.story-factbox,.story-timeline li,.story-qa-pair')].every((e) => getComputedStyle(e).breakInside === 'avoid')));
  if (shots) { await page.screenshot({ path: path.join(shots, 'print.png'), fullPage: true }); await page.pdf({ path: path.join(shots, 'print.pdf'), format: 'A4' }); }
  await page.emulateMedia({ media: 'screen' });

  // The editor.
  await context.addCookies([{ name: '__Host-imc_session', value: token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
  await page.setViewportSize({ width: 1280, height: 900 });
  const eid = await newDraft();
  await post(`/api/admin/drafts/${eid}/save`, fields(eid, [story[0]], 'Synthetic editor modules'));
  await page.goto(`${BASE}/admin/drafts/${eid}`);
  const blocks = () => page.locator('#story-blocks').inputValue().then(JSON.parse);
  const last = async () => (await blocks()).at(-1);
  const status = () => page.locator('#module-status').textContent();
  const add = async (type) => {
    await page.locator('[data-studio-tab=modules]').click();
    const summary = page.locator(`details[data-group]:has([data-add-module="${type}"]) > summary`);
    if (await summary.getAttribute('aria-expanded') === 'false') await summary.click();
    await page.locator(`[data-add-module="${type}"]`).click();
  };
  const focused = (selector) => page.evaluate((s) => document.activeElement.matches(s), selector);
  const press = async (name) => { await page.getByRole('button', { name, exact: true }).focus(); await page.keyboard.press('Enter'); };
  const field = (name) => page.locator('#module-fields').getByLabel(name, { exact: true });
  await add('pullquote');
  check('a new pull quote is empty, with placeholders', JSON.stringify([(await last()).text, (await last()).attribution]) === '["",""]' && !!await field('Pull quote text').getAttribute('placeholder'));
  check('pull quote fields offer no formatting and cut nothing', await page.locator('#module-fields').getByRole('button', { name: 'Bold' }).count() === 0 && await field('Pull quote text').getAttribute('maxlength') === null);
  await field('Pull quote text').fill(x(501));
  check('too long is kept, shown and announced', (await field('Pull quote text').inputValue()).length === 501 && await field('Pull quote text').getAttribute('aria-invalid') === 'true' && /too long: 501 of 500/.test(await page.locator('.sb-field-error:visible').textContent()) && /too long/.test(await status()));
  await field('Pull quote text').fill('Editor pull words');
  await add('factbox');
  check('a new fact box starts with one empty point; Remove is off', JSON.stringify((await last()).items) === '[""]' && await page.getByRole('button', { name: 'Remove point 1', exact: true }).isDisabled());
  await field('Point 1').fill('First');
  await press('Add point');
  check('Add point focuses the new field and announces', await focused('[data-module-field="point-1"]') && await status() === 'Point 2 added.');
  await page.keyboard.type('Second');
  await press('Move up point 2');
  check('Move up reorders, keeps focus on the moved row and announces', JSON.stringify((await last()).items) === '["Second","First"]' && await focused('[data-row="0"] [data-row-down]') && await status() === 'Point moved to position 1 of 2.');
  await press('Move down point 1');
  check('Move down works too', JSON.stringify((await last()).items) === '["First","Second"]' && await focused('[data-row="1"] [data-row-up]'));
  await press('Remove point 1');
  check('Remove focuses the next field and announces', JSON.stringify((await last()).items) === '["Second"]' && await focused('[data-module-field="point-0"]') && /Point 1 removed/.test(await status()));
  await page.locator('#blocks-undo').click();
  check('Undo restores a removed row', JSON.stringify((await last()).items) === '["First","Second"]');
  await page.locator('#blocks-redo').click();
  check('Redo removes it again', JSON.stringify((await last()).items) === '["Second"]');
  for (let i = 0; i < 7; i++) await press('Add point');
  check('eight points is the most', (await last()).items.length === 8 && await page.getByRole('button', { name: 'Add point', exact: true }).isDisabled());
  // Quick edits in two rows, or two fields of one row, are separate undo steps.
  await field('Point 1').fill('Second, edited'); await field('Point 2').fill('Typed quickly');
  await page.locator('#blocks-undo').click();
  check('undo after quick edits in two rows reverts only the last row', (await last()).items[0] === 'Second, edited' && (await last()).items[1] === '', JSON.stringify((await last()).items));
  await page.locator('#module-outline [data-select-module]').filter({ hasText: 'Fact box' }).click();
  await add('timeline');
  await field('Entry 1 label').fill('Then'); await field('Entry 1 text').fill('Something synthetic');
  await press('Add entry'); await field('Entry 2 label').fill('Now');
  await press('Move up entry 2');
  check('timeline entries move with their label and text', JSON.stringify((await last()).entries) === JSON.stringify([{ label: 'Now', text: '' }, { label: 'Then', text: 'Something synthetic' }]));
  await add('qa');
  await field('Question 1').fill('Why?'); await field('Answer 1').fill('Because.');
  await press('Add question'); await field('Question 2').fill('How?');
  await press('Remove question 2'); await page.locator('#blocks-undo').click();
  check('Q&A pairs add, remove and undo', (await last()).items.length === 2 && (await last()).items[1].question === 'How?');
  const names = await page.evaluate(() => [...document.querySelectorAll('#module-fields :is(button,input,textarea,select)')].map((e) => e.getAttribute('aria-label') || e.labels?.[0]?.firstChild?.textContent || e.textContent));
  check('every control in the panel has its own name', new Set(names).size === names.length && names.every(Boolean), names.join(' | '));
  const small = await page.evaluate(() => [...document.querySelectorAll('#module-fields :is(button,input,select,textarea)')].filter((e) => e.offsetParent && (e.getBoundingClientRect().height < 43.5 || e.getBoundingClientRect().width < 43.5)).map((e) => e.outerHTML.slice(0, 80)));
  check('panel controls are at least 44px', small.length === 0, small.join(' | '));
  const cards = await page.locator('#module-outline [data-select-module]').allTextContents();
  check('cards are labelled and summarised', ['Pull quoteEditor pull words', 'Fact box8 points · Second', 'Timeline2 entries · Now', 'Q&A2 questions · Why?'].every((s) => cards.some((c) => c.includes(s))), cards.join(' | '));
  await page.getByRole('button', { name: 'Duplicate module', exact: true }).click();
  const two = (await blocks()).slice(-2);
  check('Duplicate copies the rows under a new id', two[0].id !== two[1].id && JSON.stringify(two[0].items) === JSON.stringify(two[1].items));
  await field('Question 1').fill('Changed only here');
  check('the copy is independent', (await blocks()).at(-2).items[0].question === 'Why?');
  // Autosave, without pressing Save.
  await page.waitForResponse((res) => res.url().endsWith(`/api/admin/drafts/${eid}/save`) && res.status() === 200, { timeout: 40000 });
  check('autosave keeps all four', ['pullquote', 'factbox', 'timeline', 'qa'].every((t) => row(eid).story_blocks.includes(`"type":"${t}"`)));
  // Drag from the library to the end of the story, and a card by its handle.
  await page.locator('[data-studio-tab=modules]').click();
  const group = page.locator('details[data-group]:has([data-add-module="pullquote"]) > summary');
  if (await group.getAttribute('aria-expanded') === 'false') await group.click();
  const count = (await blocks()).length;
  const item = page.locator('[data-add-module="pullquote"]');
  await item.scrollIntoViewIfNeeded();
  const from = await item.boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2); await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 14, from.y + from.height / 2 + 10, { steps: 3 });
  await page.locator('.sb-drag-ghost').waitFor();
  await page.evaluate(() => scrollTo(0, Math.max(0, document.querySelector('#module-outline').getBoundingClientRect().top + scrollY - 200)));
  await page.waitForTimeout(300);
  const to = await page.locator('#module-outline [data-module-card]').first().boundingBox();
  await page.mouse.move(to.x + to.width / 2, to.y + 2, { steps: 8 }); await page.waitForTimeout(220); await page.mouse.up(); await page.waitForTimeout(150);
  check('a library drag inserts a magazine module where it is dropped', (await blocks()).length === count + 1 && (await blocks())[0].type === 'pullquote', JSON.stringify((await blocks()).map((b) => b.type)));
  await page.locator('[data-studio-tab=modules]').click();
  for (const [type, group_] of [['pullquote', 'writing'], ['factbox', 'writing'], ['timeline', 'layout'], ['qa', 'layout']]) check(`${type} sits in the ${group_} group`, await page.locator(`details[data-library-group="${group_}"] [data-add-module="${type}"]`).count() === 1);
  // Saved layout insert.
  const saved = page.locator('details[data-group=saved] > summary');
  if (await saved.getAttribute('aria-expanded') === 'false') await saved.click();
  await page.locator('#saved-layout-choice').selectOption({ label: 'Synthetic magazine layout' });
  const length = countStoryBlocks(await blocks());
  await page.locator('#insert-story-layout').click();
  check('a saved layout inserts empty magazine modules', countStoryBlocks(await blocks()) === length + countStoryBlocks(layouts[0].blocks) && (await blocks()).some((b) => b.type === 'qa' && b.items[0].question === ''));
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${BASE}/admin/drafts/${eid}`);
    await page.locator('#module-outline [data-select-module]').filter({ hasText: 'Q&A' }).first().click();
    await page.locator('#module-fields .sb-row').first().waitFor({ state: 'visible' });
    check(`editor fits at ${width}px`, await page.evaluate(() => document.documentElement.scrollWidth - innerWidth <= 1));
    if (shots) await page.screenshot({ path: path.join(shots, `editor-${width}.png`) });
    if (shots) { await page.locator('#module-fields .sb-row').first().evaluate((el) => el.scrollIntoView({ block: 'start' })); await page.screenshot({ path: path.join(shots, `editor-rows-${width}.png`) }); }
    await axe(page, `editor module panel at ${width}px`, '#module-inspector');
    await axe(page, `editor outline at ${width}px`, '#module-outline');
  }
  const typed = ['Pulled words', 'Named person', 'Box heading', 'Box item', 'Line heading', 'A date', 'What happened', 'A question', 'An answer'];
  const kept = moduleWords([
    { type: 'pullquote', text: typed[0], attribution: typed[1] },
    { type: 'factbox', heading: typed[2], items: [typed[3]] },
    { type: 'timeline', heading: typed[4], entries: [{ label: typed[5], text: typed[6] }] },
    { type: 'section', content: [[{ type: 'qa', items: [{ question: typed[7], answer: typed[8] }] }]] },
  ]);
  check('“Copy my text” takes every word of the magazine modules', JSON.stringify(kept) === JSON.stringify(typed), JSON.stringify(kept));
  check('no page errors', errors.length === 0, errors.join(' | '));
  console.log(`\n${checks} checks passed`);
} catch (error) {
  console.error(error);
  console.error(logs.join('').slice(-3000));
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
  try { db?.close(); } catch { /* closed */ }
  fs.rmSync(scratch, { recursive: true, force: true });
}
