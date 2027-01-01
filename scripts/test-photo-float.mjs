#!/usr/bin/env node
// Image modules with a chosen width and start line (issue #220): rules, then the built server and a real browser.
// Synthetic words and generated pictures only, in a throwaway DATA_DIR. npm run build first.
// [PORT=6100] [BASE_ROOT=<built checkout of the version before this one>] [ROLLBACK_ROOTS=<built checkouts, comma separated>]
// [PLAYWRIGHT_ROOT=] [CHROMIUM_PATH=] [CHROMIUM_NO_SANDBOX=1] [AXE_JS=] [SHOTS=<folder>] node scripts/test-photo-float.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { normalizeStoryBlocks, escapeStoryBlocks, unescapeStoryBlockPlainText, storyBlocksToMarkdown } from '../src/lib/story-blocks.ts';
import { planInsert, planMove, slotRefusal, PLACEMENT_MESSAGE } from '../src/lib/block-drop.ts';
import { photoStarts, startNote, startLimit, paragraphsOf, widthCh, fewestLines, FACES, FACE_CHARS } from '../src/lib/photo-float.ts';
import { createSatteriMarkdownProcessor } from '@astrojs/markdown-satteri';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { findPlaywright } from './test-browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require_ = process.env.PLAYWRIGHT_ROOT ? createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json')) : createRequire(import.meta.url);
const { chromium } = findPlaywright('this suite') ?? process.exit(0);
const PORT = Number(process.env.PORT || 6100);
const BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-photo-float-'));
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
if (shots) fs.mkdirSync(shots, { recursive: true });
let checks = 0;
const failures = [];
const check = (label, condition, extra = '') => { checks++; if (condition) console.log(`PASS ${label}`); else { failures.push(label); console.log(`FAIL ${label} ${extra}`); } };
const must = (label, condition, extra = '') => { assert.ok(condition, `${label} ${extra}`); check(label, true); };

// ---- rules ----
const img = (id, extra = {}) => ({ id, type: 'image', photoId: 1, alt: '', ...extra });
const kept = normalizeStoryBlocks([img('a', { placement: 'left', width: 30, linesDown: 4 })])[0];
check('width and start line are kept', kept.width === 30 && kept.linesDown === 4);
const plain = normalizeStoryBlocks([img('a', { placement: 'left' })])[0];
check('a module without them gains no field', !('width' in plain) && !('linesDown' in plain));
check('0 lines, null and "" store nothing', normalizeStoryBlocks([img('a', { placement: 'left', linesDown: 0, width: null })]).every((b) => !('linesDown' in b) && !('width' in b)) && !('width' in normalizeStoryBlocks([img('a', { width: '' })])[0]));
check('both survive wide and full, so choosing another size brings them back', normalizeStoryBlocks([img('a', { placement: 'wide', width: 30, linesDown: 4 })])[0].linesDown === 4);
for (const [name, block] of [['width 19', img('a', { width: 19 })], ['width 101', img('a', { width: 101 })], ['width 30.5', img('a', { width: 30.5 })], ['width as text', img('a', { width: '30' })],
  ['lines -1', img('a', { linesDown: -1 })], ['lines 61', img('a', { linesDown: 61 })], ['lines 1.5', img('a', { linesDown: 1.5 })], ['lines as text', img('a', { linesDown: '2' })],
  ['width on a flyer', { id: 'a', type: 'flyer', photoId: 1, width: 30 }], ['lines on a paragraph', { id: 'a', type: 'text', text: 'x', linesDown: 2 }], ['width on a gallery', { id: 'a', type: 'gallery', photos: [], width: 50 }]]) {
  let message = '';
  try { normalizeStoryBlocks([block]); } catch (e) { message = e.message; }
  check(`refused: ${name}`, /width must|start line must/.test(message), message || 'accepted');
}
for (const extra of [{ width: 50 }, { linesDown: 2 }]) {
  let message = '';
  try { normalizeStoryBlocks([{ id: 's', type: 'section', content: [[img('a', extra)]] }]); } catch (e) { message = e.message; }
  check(`inside a section ${Object.keys(extra)[0]} is refused like size and alignment`, /not available for photos inside a section/.test(message), message);
}
const sectioned = [{ id: 's', type: 'section', content: [[], []] }, img('a', { width: 50 })];
check('a sized photo cannot be dragged into a section, and the drag says why', [planMove(normalizeStoryBlocks(sectioned), 'a', { parentId: 's', column: 0, index: 0 }),
  planInsert(normalizeStoryBlocks([sectioned[0]]), img('b', { linesDown: 2 }), { parentId: 's', column: 0, index: 0 })].every((plan) => plan.message === PLACEMENT_MESSAGE)
  && [{ width: 50 }, { linesDown: 2 }].every((extra) => slotRefusal(img('c', extra), { parentId: 's', column: 0, index: 0 }) === PLACEMENT_MESSAGE));
const typed = normalizeStoryBlocks([img('a', { placement: 'right', width: 40, linesDown: 2, alt: 'a < b' })]);
check('escaping on write and unescaping keep the numbers', escapeStoryBlocks(typed)[0].width === 40 && unescapeStoryBlockPlainText(escapeStoryBlocks(typed))[0].linesDown === 2);
check('the Markdown projection ignores them', storyBlocksToMarkdown(typed) === '');

// The saved letter widths (photo-float.ts). The fallback face is compared with what the browser measures, below.
const NAMES = ['roman', 'italic', 'Times', 'Georgia'];
const SAVED_CHARS = FACE_CHARS, SAVED = Object.fromEntries(NAMES.map((n, i) => [n, FACES[i].map((x) => x / 100)]));
check('every face has a width for every character', FACES.length === 4 && FACES.every((f) => f.length === [...FACE_CHARS].length && f.every((x) => x > 0)));
/** Lines a paragraph takes when words are wrapped greedily at the column, with the saved widths. */
const wrapped = (text, list, column = 66) => {
  const of = (w) => [...w].reduce((n, c) => n + list[SAVED_CHARS.indexOf(c)], 0);
  let lines = 1, at = 0;
  for (const word of text.split(' ')) { const w = of(word); if (at && at + list[0] + w > column) { lines++; at = w; } else at += (at ? list[0] : 0) + w; }
  return lines;
};
const samples = ['Volunteers from four congregations met at the community center on Saturday to sort donated coats and pack boxes of food. '.repeat(4).trim(), 'Little hills, still rivers, a tiny lit mill. '.repeat(20).trim(), 'the quiet morning service gathered neighbours from across the valley '.repeat(9).trim(), 'JOINT MEETING: 2026 / 2027 {draft} "quoted" and \u2018more\u2019 '.repeat(8).trim()];
const over = samples.flatMap((t, i) => Object.entries(SAVED).filter(([, list]) => fewestLines(t) > wrapped(t, list)).map(([face, list]) => `${i} ${face} ${fewestLines(t)} > ${wrapped(t, list)}`));
check('the fewest lines is never more than the text takes in those faces', over.length === 0, over.join(' | '));

// ---- the estimate ----
const e = widthCh('e');
// Where a line may break. Each chunk is about 40ch: three of them are three lines when they can part, two when they can't.
const chunkOf = 'n'.repeat(36);
for (const [name, joint] of [['a space', ' '], ['a hyphen', '-'], ['an en dash', '\u2013'], ['an em dash', '\u2014'], ['a slash', '/'], ['a zero width space', '\u200b']]) {
  check(`a line breaks at ${name}`, fewestLines([chunkOf, chunkOf, chunkOf].join(joint)) === 3, String(fewestLines([chunkOf, chunkOf, chunkOf].join(joint))));
}
check('but not at a no-break space', fewestLines([chunkOf, chunkOf, chunkOf].join('\u00a0')) === 2 && fewestLines(paragraphsOf([chunkOf, chunkOf, chunkOf].join('&nbsp;')).texts[0]) === 2);
check('a word longer than a line is broken across lines', fewestLines('n'.repeat(400)) === Math.ceil(widthCh('n'.repeat(400)) / 67) && fewestLines('n'.repeat(400)) >= 6);
check('words that do not fit move down whole, which letter counting misses', fewestLines(Array(10).fill(chunkOf).join(' ')) === 10 && Math.ceil(widthCh(Array(10).fill(chunkOf).join(' ')) / 67) < 8);
check('text without spaces wraps between characters', fewestLines('\u6f22'.repeat(200)) === 5 && fewestLines('\u0e01'.repeat(600)) === 3);
// Four runs of 45ch: three lines when the characters can part anywhere, four if each run had to stay together.
check('CJK fills a line before breaking', fewestLines(Array(4).fill('\u6f22'.repeat(30)).join(' ')) === 3);
check('spaces around an invisible character count as one', widthCh('a \ufeff b') === widthCh('a b') && widthCh('a   b') === widthCh('a b'));
// 'e' is 1.01ch in the roman, 0.88 in the fallback and 0.81 in the italic: the italic decides.
check('the narrowest face decides', fewestLines('e'.repeat(800)) === 10, String(fewestLines('e'.repeat(800))));
check('unknown letters are counted narrow', widthCh('\u0436') <= 0.4 && widthCh('\u0628') <= 0.25 && widthCh('\u05d9') <= 0.4);
check('a straight quote counts no wider than the curly one it becomes', widthCh('"') <= widthCh('\u201c') && widthCh("'") <= widthCh('\u2019'));
check('code counts its wide letters as narrow ones', widthCh(paragraphsOf('`MMMM WWWW`').texts[0]) === widthCh('iiii iiii'));
check('and entities beside code are still read', paragraphsOf('`x` &amp;&nbsp;y').texts[0] === 'x i\u00a0y');
const timed = (fn) => { const at = performance.now(); fn(); return performance.now() - at; };
const LONG = ['word '.repeat(4000), 'a'.repeat(20000), '\u6f22'.repeat(20000), 'a '.repeat(10000)];
check('20,000 characters are counted quickly', LONG.every((t) => timed(() => fewestLines(t)) < 150), LONG.map((t) => Math.round(timed(() => fewestLines(t)))).join());
const SLOW = { 'a row of dashes': `x\n${'- | '.repeat(5000)}x`, 'dashes then a letter': `x\n${'-'.repeat(20000)}x`, 'open footnotes': '[^'.repeat(10000) };
for (const [name, t] of Object.entries(SLOW)) { const ms = timed(() => paragraphsOf(t)); check(`extreme text is read quickly: ${name}`, ms < 100, `${Math.round(ms)}ms`); }
// Each of these was once counted as plain text.
for (const [name, source, kept] of [['code indented with spaces and a tab', '  \tcode here', []], ['a one-column table', 'Title\n:---\nrow', []], ['a link definition over two lines', 'Intro\n\n[one]:\nhttps://example.invalid/long', ['Intro']],
  ['a definition with a long label', '[a long\nlabel]: https://example.invalid/x', []], ['a byte order mark before a heading', '\ufeff## Heading', []], ['a block of settings at the start', '+++\ntitle = "x"\n+++', []],
  ['a heading holding a picture', 'Title\nwith ![i](https://example.invalid/i.png)\n===', []]]) {
  const got = paragraphsOf(source);
  check(`not counted: ${name}`, got.texts.join('|') === kept.join('|') && !got.whole, JSON.stringify(got));
}
check('a combining accent adds nothing, composed or not', widthCh('e\u0301') === e && widthCh('\u00e9') === e && widthCh('q\u0301\u0302') === widthCh('q'));
check('joiners, variation selectors and skin tones add nothing', widthCh('\u{1F468}\u200d\u{1F469}\u200d\u{1F467}') === 3 * widthCh('\u{1F468}') && widthCh('\u2764\ufe0f') === widthCh('\u2764') && widthCh('\u{1F44D}\u{1F3FD}') === widthCh('\u{1F44D}') && widthCh('a\u00adb\u200b') === widthCh('ab'));
const markdown = await createSatteriMarkdownProcessor({});
const SOURCES = ['Plain words here.\n\nSecond paragraph\nwraps on.', 'A [link](https://example.invalid/a_(b) "Title (x)") and *emphasis*, **strong**, ~~gone~~, `code_span`.', 'A [ref][one] link.\n\n[one]: https://example.invalid/long/address', '[Read [more] here](https://example.invalid/a-very-long-address-that-must-not-count)',
  'Text &amp; &lt;b> &mdash; \\* escaped... -- --- "quotes"', 'Heading below\n---', 'Heading\n===', 'Intro\n\n## Heading\n\nAfter', 'Intro\n- item', 'Intro\n\n1. one', 'Intro\n> quoted', 'Intro\n\n```\ncode\n```', 'Intro\n\n    indented code', '| a | b |\n|---|---|\n| 1 | 2 |', 'a | b\n--|--\n1 | 2',
  'Before\n\n![alt](https://example.invalid/i.png)', 'Words[^1] here.\n\n[^1]: A note.', 'See https://example.invalid/bare and <https://example.invalid/angle> too.', 'Line one  \nline two\\\nline three', '***\nafter a rule', 'Intro\n\n- - -', '#hashtag is a paragraph', '  \tcode here', 'Title\n:---\nrow', 'Intro\n\n[one]:\nhttps://example.invalid/long', '\ufeff## Heading', '+++\ntitle = "x"\n+++', 'Title\nwith ![i](https://example.invalid/i.png)\n===', '&[^1](#+++&amp;words)here]'];
const plainHtml = (h) => h.replace(/<[^>]*>/g, '').replace(/&(#x?[0-9a-fA-F]+|[a-z]+);/g, (a, n) => ({ amp: '&', lt: '<', gt: '>', quot: '"' })[n] ?? (n[0] === '#' ? String.fromCodePoint(Number(n[1] === 'x' ? `0x${n.slice(2)}` : n.slice(1))) : '.')).replace(/[ \t\r\n\f\v]+/g, ' ').trim(); // a no-break space stays one
const longer = [];
for (const source of SOURCES) {
  const html = (await markdown.render(source.replace(/</g, '&lt;'))).code.trim();
  const real = [];
  for (let rest = html, m; (m = /^\s*<p>([\s\S]*?)<\/p>/.exec(rest)); rest = rest.slice(m[0].length)) real.push(plainHtml(m[1]));
  const { texts } = paragraphsOf(source);
  if (texts.length > real.length || texts.some((t, i) => widthCh(t) > widthCh(real[i]) + 0.01)) longer.push(`${JSON.stringify(source)} ${JSON.stringify(texts)} vs ${JSON.stringify(real)}`);
}
check('read from the Markdown, the paragraphs are never more or longer than the page renders', longer.length === 0, longer.join(' | '));
// Random Markdown, the same every run: the text counted is never wider in all than what the page shows before anything else.
let seed = 220;
const random = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
const TOKENS = ['words', 'here', 'and', 'there', 'Mmm', ' ', ' ', ' ', ' ', '\n', '\n', '\n\n', '#', '-', '--', '...', '|', ':', ':---', '[', ']', '(', ')', ']:', '](', '![', '!', '*', '**', '_', '~~', '`', '\\', '>', '=', '===', '+', '+++', '\t', '    ', '  ', '1.', '2)', '"', "'", '&amp;', '&nbsp;', '&', '<', '[^1]', 'https://example.invalid/path', '\ufeff', '\u00e9', '\u6f22'];
const wideOnes = [];
for (let i = 0; i < 600; i++) {
  const source = Array.from({ length: 2 + random(22) }, () => TOKENS[random(TOKENS.length)]).join('').trim();
  const html = (await markdown.render(source.replace(/</g, '&lt;'))).code.trim();
  let shown = 0;
  for (let rest = html, m; (m = /^\s*<p>([\s\S]*?)<\/p>/.exec(rest)); rest = rest.slice(m[0].length)) shown += widthCh(plainHtml(m[1]));
  const counted = paragraphsOf(source).texts.reduce((n, t) => n + widthCh(t), 0);
  if (counted > shown + 0.05) wideOnes.push(`${JSON.stringify(source)} ${counted.toFixed(1)} > ${shown.toFixed(1)} ${JSON.stringify(html)}`);
}
check('600 random inputs: never more text counted than the page shows', wideOnes.length === 0, `${wideOnes.length}: ${wideOnes.slice(0, 4).join(' | ')}`);
check('the run ends at a heading, list, quote, code, table, image or rule', ['a\n\n## h\n\nb', 'a\n- x', 'a\n\n> q', 'a\n\n```\nc\n```', 'a\n\n|x|\n|-|', 'a\n\n![i](u)', 'a\n\n***\n\nb'].every((m) => { const r = paragraphsOf(m); return !r.whole && r.texts.join() === 'a'; }));

const para = (id, n = 40) => ({ id, type: 'text', text: 'word '.repeat(n).trim() });
const left = (extra = {}) => ({ id: 'p', type: 'image', placement: 'left', linesDown: 40, ...extra });
const start = (blocks) => photoStarts(blocks).get('p');
const one = startLimit([para('a').text]), two = startLimit([para('a').text, para('b').text]);
check('text modules and paragraphs after the photo add up, with a little for each gap', two > 2 * one && start([left(), para('a'), para('b')]).lines === two && start([left(), { id: 't', type: 'text', text: `${para('a').text}\n\n${para('b').text}` }]).lines === two);
for (const [name, after] of [['a heading', { id: 'h', type: 'heading', text: 'H' }], ['a list', { id: 'l', type: 'list', items: ['x'] }], ['a quote', { id: 'q', type: 'quote', text: 'q' }], ['a section', { id: 's', type: 'section', content: [[], []] }], ['another photo', { id: 'x', type: 'image', placement: 'right' }]]) {
  check(`the run stops at ${name}`, start([left(), para('a'), after, para('b')]).lines === one);
}
// Ten two-line paragraphs: 20 lines, plus 0.4 for each of the nine gaps, minus 1.
check('each gap between paragraphs counts 0.4 of a line', fewestLines(para('a', 30).text) === 2 && startLimit(Array(10).fill(para('a', 30).text)) === 22);
for (const [name, inside] of [['heading', '## H'], ['list', '- item']]) {
  check(`a ${name} inside a module ends the run, whatever follows the module`, start([left(), { id: 't', type: 'text', text: `${para('a').text}\n\n${inside}` }, para('b')]).lines === one);
}
check('at the story end the run is what there is', start([left(), para('a')]).lines === one);
check('the reason is told: short, nothing to hold it, a row', start([left(), para('a')]).held === 'short' && start([left(), { id: 'h', type: 'heading', text: 'H' }]).held === 'no-text' && photoStarts([{ ...left(), id: 'o' }, left(), para('a', 400)]).get('p').held === 'row' && !start([left({ linesDown: 2 }), para('a')]).held);
check('the editor\'s words', startNote({ lines: 9, chosen: 12, held: 'short' }) === 'Starts at line 9: the text after it is too short for line 12.' && startNote({ lines: 0, chosen: 3, held: 'short' }) === 'Starts at the top: the text after it is too short for line 3.' && startNote({ lines: 2, chosen: 2 }) === '' && /no paragraph/.test(startNote({ lines: 0, chosen: 2, held: 'no-text' })) && /in a row/.test(startNote({ lines: 0, chosen: 2, held: 'row' })));

// ---- pictures and words ----
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
function png(w, h, a, b) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const at = y * (w * 3 + 1) + 1 + x * 3, t = (x / w + y / h) / 2, ring = Math.abs(Math.hypot(x - w * 0.6, y - h * 0.4) - Math.min(w, h) * 0.22) < 6;
    for (let c = 0; c < 3; c++) raw[at + c] = ring ? 255 : Math.round(a[c] + (b[c] - a[c]) * t);
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PICS = [png(720, 480, [190, 95, 40], [250, 205, 100]), png(160, 900, [35, 115, 195], [150, 220, 240]), png(1200, 200, [55, 140, 80], [205, 240, 150])];
const WORDS = 'the quiet morning service gathered neighbours from across the valley and every family brought something simple to share around the long wooden tables while children sang together'.split(' ');
const words = (n, from = 0) => { const s = Array.from({ length: n }, (_, i) => WORDS[(i + from) % WORDS.length]).join(' '); return s[0].toUpperCase() + s.slice(1) + '.'; };
const CAPTION = 'Synthetic caption. ' + 'A generated picture used only for testing the layout of the page. '.repeat(5).slice(0, 281);

const AGENT = 'synthetic-float-agent-' + 'a'.repeat(40);
const logs = [];
function serve(root, port, dir) {
  const child = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
    HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir, SITE_URL: `http://localhost:${port}`, AUTH_SECRET: 'synthetic-float-auth-' + 'x'.repeat(40),
    RESEND_API_KEY: '', EMAIL_API_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', PUBLISH_TOKEN: '', AGENT_API_TOKEN: AGENT, TURNSTILE_SECRET_KEY: '' } });
  child.stdout.on('data', (d) => logs.push(String(d))); child.stderr.on('data', (d) => logs.push(String(d)));
  return child;
}
const ready = async (port) => { for (let i = 0; i < 150; i++) { try { if ((await fetch(`http://localhost:${port}/admin/login`)).status === 200) return true; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); } return false; };

{ // Already "adopted", so no archive story is ever loaded: screenshots show synthetic content only.
  const seed = openDatabase(scratch);
  runMigrations(seed, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  seed.prepare('INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?)').run('git_adopted_at', new Date().toISOString(), Date.now());
  seed.close();
}
const server = serve(ROOT, PORT, scratch);
const others = [];
let browser, db;
try {
  must('built server starts with a throwaway database', await ready(PORT));
  db = new DatabaseSync(path.join(scratch, 'imconnected.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  const now = Date.now();
  const userId = Number(db.prepare("INSERT INTO users(email,name,role,status,created_at,updated_at) VALUES ('float-synthetic@example.invalid','Synthetic Editor','admin','active',?,?)").run(now, now).lastInsertRowid);
  const token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)').run(createHash('sha256').update(token).digest('hex'), userId, now, now, now + 3600_000);
  const cookie = `__Host-imc_session=${token}`;
  const post = (url, values) => { const form = new FormData(); for (const [k, v] of Object.entries(values)) form.set(k, String(v)); return fetch(BASE + url, { method: 'POST', headers: { Origin: BASE, Cookie: cookie }, body: form, redirect: 'manual' }); };
  const row = (id) => db.prepare('SELECT * FROM drafts WHERE id=?').get(id);
  const fields = (id, blocks, title, extra = {}) => ({ version: row(id).updated_at, title, author: 'Synthetic Editor', section: 'news', area: 'conference', date: new Date().toISOString().slice(0, 10), body: storyBlocksToMarkdown(blocks), photoLayout: 'one', storyBlocks: JSON.stringify(blocks), ...extra });
  /** A draft with the three generated photos; returns its id and their ids. */
  async function newDraft(extra = {}) {
    const id = Number((await post('/api/admin/drafts/new', {})).headers.get('location').split('/').pop());
    const form = new FormData(); form.set('op', 'upload'); form.set('version', String(row(id).updated_at));
    PICS.forEach((bytes, i) => form.append('photos', new Blob([bytes], { type: 'image/png' }), `synthetic-${i + 1}.png`));
    const r = await fetch(`${BASE}/api/admin/drafts/${id}/photos`, { method: 'POST', headers: { Origin: BASE, Cookie: cookie }, body: form, redirect: 'manual' });
    assert.ok(r.status < 400, await r.text());
    const photos = db.prepare('SELECT id FROM draft_photos WHERE draft_id=? ORDER BY position,id').all(id).map((p) => p.id);
    assert.equal(photos.length, 3);
    return { id, photos, extra };
  }
  const save = async (draft, blocks, title, extra = {}) => post(`/api/admin/drafts/${draft.id}/save`, fields(draft.id, blocks, title, { ...draft.extra, ...extra }));
  const publish = async (draft) => post(`/api/admin/drafts/${draft.id}/publish`, { version: row(draft.id).updated_at });
  async function story(title, make, extra = {}) {
    const draft = await newDraft(extra);
    const blocks = make(draft.photos);
    const r = await save(draft, blocks, title);
    assert.equal(r.status, 200, `${title}: ${await r.text()}`);
    assert.equal((await publish(draft)).status, 303, `${title} publishes`);
    const slug = row(draft.id).slug;
    return { ...draft, blocks, slug, url: `${BASE}/stories/${slug}/` };
  }
  const stored = (slug) => db.prepare('SELECT story_blocks, body, rev FROM stories WHERE slug=?').get(slug);
  const storedImages = (slug) => JSON.parse(stored(slug).story_blocks).filter((b) => b.type === 'image').map((b) => [b.placement ?? '', b.width ?? 0, b.linesDown ?? 0].join('/'));

  const text = (id, n, from) => ({ id, type: 'text', text: words(n, from) });
  const photo = (id, photoId, placement, width, linesDown) => ({ id, type: 'image', photoId, alt: `Synthetic ${id}`, ...(placement ? { placement } : {}), ...(width ? { width } : {}), ...(linesDown ? { linesDown } : {}) });

  // Every side, width and offset, each beside its own long paragraph.
  const matrixOf = (side) => story(`Synthetic matrix ${side}`, ([a, b, c]) => [0, 20, 70, 100].flatMap((width, w) => [0, 3, 60].flatMap((lines, l) => {
    const key = `${side[0]}${width}-${lines}`;
    return [photo(`p${key}`, [a, b, c][(w + l) % 3], side, width, lines), text(`t${key}`, 170, w * 5 + l)];
  })));
  const matrices = [await matrixOf('left'), await matrixOf('right')];
  const [matrix] = matrices;
  // What can follow a floated photo, several photos in a row, short paragraphs and long words.
  const followers = await story('Synthetic followers', ([a, b, c]) => {
    let n = 0;
    const lead = (lines = 6, width = 55, side = 'left') => photo(`f${n++}`, [a, b, c][n % 3], side, width, lines);
    return [
      lead(), text('short', 12), text('after-short', 90, 3),
      lead(), { id: 'h', type: 'heading', level: 2, text: 'A synthetic heading' },
      lead(), { id: 'ul', type: 'list', items: ['Synthetic point one that is long enough to wrap beside a photograph', 'Point two'] },
      lead(), { id: 'bq', type: 'quote', text: words(30) },
      lead(), { id: 'sec', type: 'section', content: [[text('c1', 30)], [text('c2', 30)]] },
      lead(), { id: 'pq', type: 'pullquote', text: 'Synthetic pull words', attribution: 'Synthetic Speaker' },
      lead(), { id: 'fb', type: 'factbox', heading: 'Synthetic facts', items: ['One', 'Two'] },
      lead(), { id: 'tl', type: 'timeline', heading: 'Synthetic times', entries: [{ label: 'Spring', text: words(10) }] },
      lead(), { id: 'qa', type: 'qa', items: [{ question: 'A synthetic question?', answer: words(30) }] },
      lead(5, 40, 'left'), lead(5, 40, 'right'), lead(5, 0, 'right'), text('row', 200, 7),
      lead(2, 70), { id: 'long', type: 'text', text: `${words(20)} ${'Synthetic'.repeat(30)} https://example.invalid/${'a'.repeat(160)} ${words(60)}` },
      lead(4, 30), { id: 'br', type: 'text', text: `${words(8)}\n\n${words(120, 2)}` },
      photo('old-right', a, 'right'), text('old', 60), photo('sized-left', a, 'left', 40), text('old2', 120),
      photo('centre', c, undefined, 40), text('mid', 40),
      // Narrow letters make the fewest lines for their number of characters: the hardest case for the limit.
      photo('narrow', a, 'left', 30, 60), { id: 'thin', type: 'text', text: 'Little hills, still rivers, a tiny lit mill. '.repeat(22) },
      lead(8, 50), // the end of the story
    ];
  });
  // The everyday story: one photo in each of two neighbouring paragraphs of ordinary length. Both start where they were put.
  const everyday = await story('Synthetic everyday', ([a, b]) => [text('e0', 40), photo('first', a, 'right', 40, 4), text('e1', 105, 2), photo('second', b, 'left', 30, 2), text('e2', 75, 5),
    // A tall start in a short paragraph just before another: the next photo must still start inside its own paragraph.
    photo('third', a, 'right', 50, 3), text('e3', 60), photo('fourth', b, 'right', 30, 3), text('e4', 75, 1)]);
  // Where the text beside a photo ends: every case, each photo asking for more than it can have.
  const runWords = { a: words(45), b: words(60, 3), c1: words(20, 1), c2: words(40, 2), c3: words(50, 4) };
  const H = (id) => ({ id, type: 'heading', level: 2, text: 'A synthetic heading' });
  const tall = (id, photoId, side = 'left') => photo(id, photoId, side, 30, 60);
  const t = (id, value) => ({ id, type: 'text', text: value });
  const runs = await story('Synthetic runs', ([a, b, c]) => [
    tall('second-module', a), t('r1', runWords.a), t('r2', runWords.b), H('h1'),
    tall('many-paragraphs', b, 'right'), t('r3', `${runWords.c1}\n\n${runWords.c2}\n\n${runWords.c3}`), H('h2'),
    tall('inline-heading', c), t('r4', `${runWords.b}\n\n## Inside the module\n\n${runWords.a}`), t('r4b', runWords.a), H('h3'),
    tall('inline-list', a), t('r5', `${runWords.b}\n\n- one\n- two`), t('r5b', runWords.a), H('h4'),
    tall('before-list', b), t('r6', runWords.b), { id: 'rl', type: 'list', items: ['Synthetic item'] }, H('h5'),
    tall('before-quote', c), t('r7', runWords.b), { id: 'rq', type: 'quote', text: words(12) }, H('h6'),
    tall('before-photo', a), t('r8', runWords.b), photo('wide-one', b, 'wide'),
    tall('before-section', c), t('r9', runWords.b), { id: 'rs', type: 'section', content: [[text('s1', 12)], [text('s2', 12)]] },
    tall('at-end', a), t('r10', runWords.b),
  ]);
  const RUNS = { 'second-module': [runWords.a, runWords.b], 'many-paragraphs': [runWords.c1, runWords.c2, runWords.c3], 'inline-heading': [runWords.b], 'inline-list': [runWords.b], 'before-list': [runWords.b], 'before-quote': [runWords.b], 'before-photo': [runWords.b], 'before-section': [runWords.b], 'at-end': [runWords.b] };
  // Text that is hard to count, each with a photo asking for more than it can have.
  const lorem = 'Volunteers from four congregations met at the community center on Saturday to sort donated coats, pack boxes of food and plan the winter schedule. The organizers said that nearly sixty people came during the day, and that many stayed for the shared meal afterwards. ';
  const KINDS = [lorem.repeat(5), 'Little hills, still rivers, a tiny lit mill; it is still lit till fall. '.repeat(14), 'In 1911, 11 of 1,111 members gave $1,100 (11%); by 7:15 p.m. it had 71. '.repeat(12), 'JOINT MEETING OF THE IOWA AND MISSOURI YOUTH IN OCTOBER. '.repeat(10),
    'A well-known, long-standing, community-wide, volunteer-led, twice-yearly clothing-and-food drive/sale\u2014or so it\u2019s said\u2014ran on. '.repeat(8), `See https://example.invalid/${'very-long-address/'.repeat(30)} and ${'Synthetic'.repeat(30)} for more. ${lorem}`,
    '**Bold words in a row** and *italic words in a row* with [a link with words](https://example.invalid/a/b/c) and `some code MMMM`. '.repeat(9), '\u6f22\u5b57\u306e\u6587\u7ae0\u3067\u3059\u3002'.repeat(60), `${'one\u00a0two\u00a0three\u00a0four\u00a0five '.repeat(30)}${lorem}`, '\u201cWe didn\u2019t think it\u2019d fit,\u201d she said \u2014 \u201cbut it did.\u201d '.repeat(12), '*' + lorem.repeat(5).trim() + '*'];
  // Paragraphs of about 5, 10, 15 and 20 lines in the story column.
  const plain = lorem.repeat(8).split(' ');
  const SIZES = [5, 10, 15, 20].map((lines) => `${plain.slice(0, Math.round(lines * 11.6) - 3).join(' ')}.`);
  const blockOf = (texts) => ([a, b, c]) => texts.flatMap((value, i) => [photo(`k${i}`, [a, b, c][i % 3], i % 2 ? 'right' : 'left', 30, 60), t(`x${i}`, value), H(`h${i}`)]);
  const kinds = await story('Synthetic kinds', blockOf(KINDS));
  const sized = await story('Synthetic sizes', blockOf(SIZES));
  // Captions of 300 characters, a narrow tall and a very wide picture, whole-photo fit and a zoomed crop.
  const crops = await story('Synthetic crops', ([a, b, c]) => [
    photo('tall', b, 'left', 30, 2), text('t1', 220), photo('wide', c, 'right', 45, 3), text('t2', 220, 4), photo('plain', a, 'left', 20, 1), text('t3', 220, 9),
  ]);
  {
    const draftId = crops.id;
    await post('/api/admin/stories/edit', { slug: crops.slug });
    const [a, b, c] = db.prepare('SELECT id FROM draft_photos WHERE draft_id=? ORDER BY position,id').all(draftId).map((p) => p.id);
    const blocks = JSON.parse(row(draftId).story_blocks);
    const r = await save(crops, blocks, 'Synthetic crops', { [`photo_${a}_caption`]: CAPTION, [`photo_${b}_caption`]: CAPTION, [`photo_${b}_fit`]: 'contain', [`photo_${b}_fitFill`]: 'blur', [`photo_${a}_zoom`]: '2', [`photo_${a}_focalX`]: '20', [`photo_${a}_focalY`]: '80', [`photo_${c}_caption`]: 'Synthetic short caption' });
    assert.equal(r.status, 200, await r.text());
    assert.equal((await publish(crops)).status, 303);
  }

  // ---- what is written and kept ----
  const sizes = (s) => s.blocks.filter((b) => b.type === 'image').map((b) => [b.placement, b.width ?? 0, b.linesDown ?? 0].join('/')).join();
  check('publishing keeps every width and start line', matrices.every((s) => storedImages(s.slug).join() === sizes(s)));
  let r = await post('/api/admin/stories/edit', { slug: followers.slug });
  const reopened = () => JSON.parse(row(followers.id).story_blocks).filter((b) => b.type === 'image').map((b) => [b.placement ?? '', b.width ?? 0, b.linesDown ?? 0].join('/')).join();
  const want = storedImages(followers.slug).join();
  check('reopening a live story gives them back', r.status === 303 && reopened() === want, reopened());
  await save(followers, JSON.parse(row(followers.id).story_blocks), 'Synthetic followers, edited live');
  check('publishing the live edit keeps them', (await publish(followers)).status === 303 && storedImages(followers.slug).join() === want);
  {
    const agent = async (body) => { const res = await fetch(BASE + '/api/agent/stories/reopen', { method: 'POST', headers: { Authorization: `Bearer ${AGENT}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, data: await res.json() }; };
    const out = await agent({ slug: followers.slug, requestId: 'float-reopen-1', changes: { title: 'Synthetic followers, by the agent' } });
    check('an agent reopen keeps them', out.status === 201 && reopened() === want, JSON.stringify(out));
    const made = await fetch(BASE + '/api/agent/stories', { method: 'POST', headers: { Authorization: `Bearer ${AGENT}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sourceUrl: 'https://example.invalid/float', title: 'Synthetic agent story', body: words(30), storyBlocks: [photo('x', 1, 'left', 30, 3)] }) });
    const madeBody = await made.json();
    check('the agent still cannot create modules', made.status >= 400 || db.prepare('SELECT story_blocks FROM drafts WHERE id=?').get(madeBody.id).story_blocks === '[]');
  }
  // A revision restores them.
  await save(followers, [text('only', 60)], 'Synthetic followers, emptied');
  const revisions = (await (await fetch(`${BASE}/api/admin/drafts/${followers.id}/revisions`, { headers: { Cookie: cookie } })).json()).revisions;
  r = await post(`/api/admin/drafts/${followers.id}/revisions`, { version: row(followers.id).updated_at, revisionId: revisions[0].id });
  check('restoring a revision brings them back', r.status === 200 && reopened() === want, reopened());
  await publish(followers);
  r = await post('/api/admin/layouts', { op: 'save', name: 'Synthetic float layout', blocks: JSON.stringify(crops.blocks) });
  const layouts = (await (await fetch(BASE + '/api/admin/layouts', { headers: { Cookie: cookie } })).json()).layouts;
  check('a saved layout keeps them', r.status === 201 && layouts[0].blocks.filter((b) => b.type === 'image').map((b) => `${b.width}/${b.linesDown}`).join() === '30/2,45/3,20/1');
  const feed = await (await fetch(BASE + '/stories.json')).json();
  const fed = feed.stories.find((s) => s.title === 'Synthetic crops');
  check('stories.json carries them and stays version 1', feed.version === 1 && fed.storyBlocks[0].width === 30 && fed.storyBlocks[0].linesDown === 2);
  r = await post(`/api/admin/drafts/${matrix.id}/save`, { ...fields(matrix.id, [], 'x'), body: 'x', storyBlocks: JSON.stringify([photo('x', 1, 'left', 19)]) });
  check('the server refuses a bad width with a message', r.status === 400 && /width must be a whole percent/.test((await r.json()).error));

  // ---- pages without them are untouched ----
  const old = await story('Synthetic without sizes', ([a, b]) => [photo('o1', a, 'left'), text('o2', 120), photo('o3', b), text('o4', 40), photo('o5', a, 'wide')]);
  const oldPage = await (await fetch(old.url)).text();
  check('a story without them gets no new style or attribute', !/data-photo-(width|lines)|--photo-|container:story/.test(oldPage) && /data-placement="left">/.test(oldPage));
  const sizedPage = await (await fetch(crops.url)).text();
  check('a story with them gets the style once', sizedPage.split('container:story').length === 2);
  if (process.env.BASE_ROOT) {
    const before = serve(process.env.BASE_ROOT, PORT + 1, scratch); others.push(before);
    must('the earlier version starts on the same database', await ready(PORT + 1));
    // Built asset names and the port are the only differences two builds of the same page may have.
    const tidy = (html, port) => html.replaceAll(`localhost:${port}`, 'HOST').replace(/\/_astro\/[\w.@-]+/g, 'ASSET').replace(/<script type="module">[\s\S]*?<\/script>/g, 'SCRIPT');
    const a = tidy(await (await fetch(old.url)).text(), PORT), b = tidy(await (await fetch(old.url.replace(`:${PORT}`, `:${PORT + 1}`))).text(), PORT + 1);
    let at = 0; while (at < a.length && a[at] === b[at]) at++;
    check('its page is byte for byte what the earlier version serves', a === b, `differs at ${at}: ${a.slice(at - 80, at + 80)} | ${b.slice(at - 80, at + 80)}`);
    before.kill();
  }

  // ---- browser ----
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  await context.route(/^https?:\/\/(?!localhost)/, (route) => route.abort()); // no web fonts: the same fallback face every run
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    window.__spoken = [];
    window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { getVoices: () => [], addEventListener() {}, cancel() {}, resume() {}, pause() {}, speak(u) { window.__spoken.push(u.text); setTimeout(() => u.onend && u.onend({}), 0); } } });
  });
  /** Every photo against every line of text on the page. */
  const measure = () => page.evaluate(async () => {
    for (const i of document.images) { i.loading = 'eager'; if (!i.complete) await i.decode().catch(() => {}); }
    const prose = document.querySelector('.prose'), column = prose.getBoundingClientRect(), em = parseFloat(getComputedStyle(prose).fontSize);
    const lines = [];
    const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      if (node.parentElement.closest('figure') || !node.textContent.trim()) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      for (const r of range.getClientRects()) if (r.width > 1) lines.push({ top: r.top, bottom: r.bottom, left: r.left, right: r.right, node: node.parentElement });
    }
    const figures = [...prose.querySelectorAll(':scope > figure.story-module-image')].map((f) => {
      const box = f.getBoundingClientRect(), style = getComputedStyle(f), float = style.float;
      let next = f.nextElementSibling; while (next?.matches('figure')) next = next.nextElementSibling;
      const paragraph = next?.matches('.story-module-text') ? next.querySelector(':scope > p:first-child') : null;
      const p = paragraph?.getBoundingClientRect();
      // The text beside a photo: every plain paragraph after it, up to anything else.
      let last = null;
      for (let m = next; m?.matches('.story-module-text'); m = m.nextElementSibling) {
        const kids = [...m.children], stop = kids.findIndex((k) => k.tagName !== 'P');
        if (stop !== 0 && kids.length) last = kids[(stop < 0 ? kids.length : stop) - 1];
        if (stop >= 0) break;
      }
      // A line must not run under the picture or its caption.
      const covered = lines.filter((l) => l.right > box.left + 1 && l.left < box.right - 1 && l.bottom > box.top + 2 && l.top < box.bottom - 2).length;
      const beside = float === 'none' || !f.matches('[data-photo-width],[data-photo-lines]') ? null : column.width - box.width - parseFloat(style.marginLeft) - parseFloat(style.marginRight);
      const lineHeight = parseFloat(style.lineHeight);
      // Lines above the photo that use the part of the column the photo takes lower down.
      const above = paragraph ? lines.filter((l) => paragraph.contains(l.node) && l.bottom <= box.top + 4 && (float === 'left' ? l.left < box.right - 4 : l.right > box.left + 4)).length : 0;
      return {
        id: f.dataset.moduleId, float, width: box.width, column: column.width, covered, beside, above, em,
        down: Number(f.style.getPropertyValue('--photo-lines') || 0), lineHeight,
        pastEnd: p && last ? box.top - last.getBoundingClientRect().bottom : null, fromStart: p ? box.top - p.top : null,
        out: box.right > innerWidth + 1 || box.left < -1,
        ratio: f.querySelector('img').getBoundingClientRect().width / f.querySelector('img').getBoundingClientRect().height,
      };
    });
    return { figures, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, wide: [...prose.querySelectorAll('*')].filter((e) => !e.closest('.sr-only') && e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.tagName + '.' + e.className).slice(0, 3) };
  });
  async function layout(name, url, width, prepare) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(url);
    if (prepare) await prepare();
    const m = await measure();
    const bad = (test) => m.figures.filter(test).map((f) => `${f.id} ${JSON.stringify(f)}`).slice(0, 3).join(' | ');
    check(`${name} ${width}px: no sideways scrolling`, m.overflow <= 0, `${m.overflow} ${m.wide}`);
    check(`${name} ${width}px: no text under a photo`, !m.figures.some((f) => f.covered), bad((f) => f.covered));
    check(`${name} ${width}px: text beside a photo keeps 14em`, !m.figures.some((f) => f.beside !== null && f.beside < 14 * f.em - 1), bad((f) => f.beside !== null && f.beside < 14 * f.em - 1));
    // Only a photo given a start line is held to it: an older plain float may hang past a short paragraph, as before.
    // At the lowest it starts beside the last line: one line above the end, less its own small top margin (.3em).
    const low = (f) => f.down && f.pastEnd !== null && f.pastEnd > -(f.lineHeight - 0.3 * f.em - 1.5);
    check(`${name} ${width}px: no photo starts below the end of its text`, !m.figures.some(low), bad(low));
    if (width < 768) check(`${name} ${width}px: photos are full width between paragraphs`, m.figures.every((f) => f.float === 'none' && Math.abs(f.width - f.column) < 1.5), bad((f) => f.float !== 'none' || Math.abs(f.width - f.column) >= 1.5));
    return m;
  }
  const WIDTHS = [320, 360, 390, 768, 1024, 1280, 1920];
  for (const [at, side] of ['left', 'right'].entries()) for (const width of WIDTHS) {
    const m = await layout(`matrix ${side}`, matrices[at].url, width);
    if (width >= 768) {
      const floats = m.figures.filter((f) => f.float !== 'none');
      check(`matrix ${side} ${width}px: every photo floats`, floats.length === 12, String(floats.length));
      // The text is the same length in every case, long enough for 3 lines: exactly 3 full-width lines above.
      const three = m.figures.filter((f) => f.id.endsWith('-3'));
      check(`matrix ${side} ${width}px: 3 lines down is 3 full lines above the photo`, three.every((f) => f.down === 3 && f.above === 3 && Math.abs(f.fromStart - 3 * f.lineHeight) < f.lineHeight * 0.6), JSON.stringify(three.map((f) => [f.id, f.down, f.above, Math.round(f.fromStart / f.lineHeight * 10) / 10])));
      const most = m.figures.filter((f) => f.id.endsWith('-60'));
      check(`matrix ${side} ${width}px: 60 lines is held inside the paragraph, and well down it`, most.every((f) => f.down >= 8 && f.down < 17 && f.above >= 8), JSON.stringify(most.map((f) => [f.id, f.down, f.above])));
      const shares = Object.fromEntries(m.figures.filter((f) => f.id.endsWith('-0')).map((f) => [f.id, Math.round(f.width / f.column * 100)]));
      check(`matrix ${side} ${width}px: width follows the choice, and stops where the text needs room`, shares[`p${side[0]}0-0`] === 45 && shares[`p${side[0]}20-0`] >= 23 && shares[`p${side[0]}20-0`] <= 25 && shares[`p${side[0]}70-0`] === shares[`p${side[0]}100-0`] && shares[`p${side[0]}70-0`] >= 52 && shares[`p${side[0]}70-0`] <= 54, JSON.stringify(shares));
    }
    if (shots && (width === 390 || width === 1280)) await page.screenshot({ path: path.join(shots, `matrix-${side}-${width}.png`), fullPage: true });
  }
  for (const width of WIDTHS) {
    const m = await layout('followers', followers.url, width);
    if (width >= 768) {
      const by = Object.fromEntries(m.figures.map((f) => [f.id, f]));
      check(`followers ${width}px: only the first of photos in a row starts lower`, by.f9.down === 5 && by.f10.down === 0 && by.f11.down === 0, JSON.stringify([by.f9.down, by.f10.down, by.f11.down]));
      // f0 asks for 6 lines before a 12-word paragraph: the next text module is part of the same run, so it gets them.
      check(`followers ${width}px: a short paragraph followed by more text holds the photo where chosen; no paragraph holds it at the top`, by.f0.down === 6 && ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8'].every((id) => by[id].down === 0), JSON.stringify(Object.values(by).map((f) => [f.id, f.down])));
      check(`followers ${width}px: a sized photo never sits opposite another`, await page.evaluate(() => { const r = [...document.querySelectorAll('.prose > figure[data-placement]')].map((f) => f.getBoundingClientRect()); return r.every((b, i) => r.slice(i + 1).every((o) => o.top >= b.bottom - 1)); }));
      check(`followers ${width}px: narrow letters still hold the photo inside their paragraph`, by.narrow.down >= 3 && by.narrow.pastEnd < -by.narrow.lineHeight / 2, JSON.stringify(by.narrow));
      const centre = by.centre;
      check(`followers ${width}px: a narrowed photo without a side is centred`, Math.abs(centre.width - Math.max(centre.column * 0.4, 8 * centre.em)) < 2 && await page.evaluate(() => { const f = document.querySelector('[data-module-id=centre]').getBoundingClientRect(), c = document.querySelector('.prose').getBoundingClientRect(); return Math.abs((f.left - c.left) - (c.right - f.right)) < 2; }), JSON.stringify(centre));
      check(`followers ${width}px: a section starts below the photo, at its full width`, await page.evaluate(() => { const s = document.querySelector('.story-section').getBoundingClientRect(); const f = document.querySelector('[data-module-id=f4]').getBoundingClientRect(); return s.top >= f.bottom - 1; }));
    }
    if (shots && (width === 390 || width === 1280)) await page.screenshot({ path: path.join(shots, `followers-${width}.png`), fullPage: true });
  }
  for (const width of [768, 1280]) {
    const m = await layout('everyday', everyday.url, width);
    check(`everyday ${width}px: every photo starts on the line chosen`, m.figures.map((f) => [f.down, f.above].join('/')).join() === '4/4,2/2,3/3,3/3', JSON.stringify(m.figures.map((f) => [f.id, f.down, f.above])));
  }
  for (const width of WIDTHS) {
    const m = await layout('runs', runs.url, width);
    if (width < 768) continue;
    const by = Object.fromEntries(m.figures.map((f) => [f.id, f]));
    for (const [id, texts] of Object.entries(RUNS)) {
      const f = by[id], want = startLimit(texts);
      check(`runs ${width}px: ${id} starts ${want} lines down, beside its own text`, f.down === want && want >= 2 && Math.abs(f.fromStart - want * f.lineHeight) < f.lineHeight * 0.6 && f.pastEnd < -f.lineHeight / 2, JSON.stringify(f));
    }
    check(`runs ${width}px: a second module and more paragraphs count`, by['second-module'].down > startLimit([runWords.a]) && by['many-paragraphs'].down > startLimit([runWords.c1]) + 1);
    if (shots && width === 1280) await page.screenshot({ path: path.join(shots, 'runs-1280.png'), fullPage: true });
  }
  for (const width of [768, 1280]) {
    for (const [name, url] of [['kinds', kinds.url], ['sizes', sized.url]]) {
      const m = await layout(name, url, width);
      // How many lines each paragraph takes by itself, and how far down the photo asked for 60 was drawn.
      const bare = await page.evaluate(() => [...document.querySelectorAll('.prose > figure')].map((f) => { const p = f.nextElementSibling.querySelector('p'); f.style.display = 'none'; const lines = Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight)); f.style.display = ''; return lines; }));
      const texts = name === 'kinds' ? KINDS : SIZES;
      const counted = texts.map((value) => fewestLines(paragraphsOf(value).texts.join(' ')));
      console.log(`INFO ${name} ${width}px: real lines ${bare.join()}; counted ${counted.join()}; drawn at ${m.figures.map((f) => f.down).join()}`);
      check(`${name} ${width}px: never more lines counted than the paragraph has`, counted.every((n, i) => n <= bare[i]), `${counted} vs ${bare}`);
      // Within three lines of the end, not two: the count also has to hold for Georgia, whose letters fit more to a line.
      if (name === 'sizes') check(`sizes ${width}px: a photo can be set low in a paragraph`, m.figures.every((f, i) => f.down >= bare[i] - 3), `${m.figures.map((f) => f.down)} of ${bare}`);
      if (shots && width === 1280 && name === 'sizes') await page.screenshot({ path: path.join(shots, 'sizes-1280.png'), fullPage: true });
    }
  }
  // The saved fallback widths against the fallback face of the machine running this (a face with the widths of Times here).
  const measured = await page.evaluate((chars) => { const c = document.createElement('canvas').getContext('2d'); c.font = '17px Georgia, serif'; const zero = c.measureText('0'.repeat(100)).width; return [...chars].map((ch) => c.measureText(ch.repeat(100)).width / zero); }, FACE_CHARS);
  check('the saved fallback widths are no wider than the fallback face draws', FACES[2].every((w, i) => w / 100 <= measured[i] + 0.005), FACES[2].map((w, i) => w / 100 > measured[i] + 0.005 ? `${[...FACE_CHARS][i]} ${w / 100} > ${measured[i].toFixed(3)}` : '').filter(Boolean).join(' | '));
  for (const width of WIDTHS) {
    const m = await layout('crops', crops.url, width);
    check(`crops ${width}px: every crop keeps 16:9`, m.figures.every((f) => Math.abs(f.ratio - 16 / 9) < 0.03), JSON.stringify(m.figures.map((f) => f.ratio)));
    if (shots && (width === 390 || width === 1280)) await page.screenshot({ path: path.join(shots, `crops-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(crops.url);
  check('the whole-photo fit and the zoom are applied, captions are whole', await page.evaluate((caption) => document.querySelector('[data-module-id=tall] a[data-fit=contain]') && getComputedStyle(document.querySelector('[data-module-id=plain] img')).scale === '2' && [...document.querySelectorAll('.photo-caption')].filter((c) => c.textContent === caption && c.scrollWidth <= c.clientWidth + 1).length === 2, CAPTION));
  // Large text: the column holds less, so photos take the whole width instead of squeezing the words.
  for (const [zoom, width] of [[150, 1024], [200, 768], [200, 1280], [300, 1280]]) {
    const big = () => page.addStyleTag({ content: `html{font-size:${zoom}%!important}` });
    await layout(`large text ${zoom}%`, followers.url, width, big);
    await layout(`large text ${zoom}% matrix`, matrix.url, width, big);
  }
  // A browser's own minimum font size and user spacing (WCAG 1.4.12).
  const spacing = () => page.addStyleTag({ content: '*{letter-spacing:.12em!important;word-spacing:.16em!important;line-height:1.5!important}p{margin-bottom:2em!important}' });
  await layout('text spacing', matrix.url, 1024, spacing);
  await layout('text spacing followers', followers.url, 768, spacing);
  for (const theme of ['current', 'wheat', 'cedar', 'brick']) {
    const stamp = () => page.evaluate((t) => { if (t !== 'current') document.documentElement.dataset.theme = t; }, theme);
    await layout(`theme ${theme}`, crops.url, 1280, stamp);
  }
  await page.emulateMedia({ forcedColors: 'active' });
  await layout('forced colors', crops.url, 1280);
  await layout('forced colors', crops.url, 390);
  if (shots) await page.screenshot({ path: path.join(shots, 'forced-colors-390.png'), fullPage: true });
  await page.emulateMedia({ forcedColors: 'none', media: 'print' });
  for (const [name, url] of [['print matrix', matrix.url], ['print crops', crops.url]]) await layout(name, url, 700);
  await layout('print wide paper', crops.url, 1024);
  {
    // Landscape paper can be wider than the column the estimate assumes (Feature, Photo essay): no offset in print.
    const m = await layout('print landscape', matrix.url, 1122, () => page.addStyleTag({ content: '.article .prose{max-width:none!important}' }));
    check('print: every photo with a start line starts at the top', m.figures.length > 0 && await page.evaluate(() => [...document.querySelectorAll('figure[data-photo-lines]')].every((f) => { const s = getComputedStyle(f); return s.shapeOutside === 'none' && parseFloat(s.marginTop) < parseFloat(s.lineHeight); })));
  }
  if (shots) await page.pdf({ path: path.join(shots, 'print.pdf'), format: 'A4', printBackground: true });
  await page.emulateMedia({ media: 'screen' });

  // Viewer and Listen.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(crops.url);
  await page.locator('[data-module-id=tall] a[data-photo]').click();
  check('the photo viewer opens a floated photo', await page.locator('dialog.viewer[open]').count() === 1);
  await page.keyboard.press('Escape');
  await page.locator('[data-module-id=wide] a[data-photo]').focus();
  await page.keyboard.press('Enter');
  check('and by keyboard', await page.locator('dialog.viewer[open]').count() === 1);
  await page.keyboard.press('Escape');
  await page.locator('[data-listen-start]').click();
  await page.waitForFunction(() => document.querySelector('[data-listen-status]').textContent === 'Finished.');
  const spoken = (await page.evaluate(() => window.__spoken)).join(' ');
  check('Listen reads the paragraphs and no caption or style', spoken.includes(words(220).slice(0, 80)) && !spoken.includes('Synthetic caption') && !/container|shape-outside/.test(spoken), spoken.slice(0, 200));
  if (process.env.AXE_JS) for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(followers.url);
    await page.addScriptTag({ path: process.env.AXE_JS });
    const found = await page.evaluate(async () => (await window.axe.run('#article-body')).violations.filter((v) => v.id !== 'heading-order').map((v) => `${v.id} ${v.nodes[0].target}`));
    check(`axe: story body at ${width}px`, found.length === 0, found.join(' | '));
  }

  // ---- the editor ----
  await context.addCookies([{ name: '__Host-imc_session', value: token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
  const editing = await newDraft();
  await save(editing, [photo('pic', editing.photos[0], undefined), text('para', 200)], 'Synthetic editor story');
  await page.goto(`${BASE}/admin/drafts/${editing.id}`);
  const blocks = () => page.locator('#story-blocks').inputValue().then(JSON.parse);
  const control = (name) => page.locator(`#module-fields [data-module-field="${{ 'Size and alignment': 'placement', 'Photo width': 'width', 'Start line': 'linesDown' }[name]}"]`);
  await page.locator('#module-outline [data-select-module]').first().click();
  check('a column-width photo offers width but no start line', await control('Photo width').count() === 1 && await control('Start line').count() === 0);
  await control('Size and alignment').selectOption('left');
  check('choosing a side shows the start line and keeps focus', await control('Start line').count() === 1 && await page.evaluate(() => document.activeElement.dataset.moduleField === 'placement'));
  await control('Photo width').selectOption('30');
  await control('Start line').selectOption('4');
  check('the fields write the module', (await blocks())[0].width === 30 && (await blocks())[0].linesDown === 4);
  await page.locator('#blocks-undo').click();
  check('Undo takes the start line back only', (await blocks())[0].width === 30 && !('linesDown' in (await blocks())[0]));
  await page.locator('#blocks-redo').click();
  check('Redo puts it back', (await blocks())[0].linesDown === 4 && await control('Start line').inputValue() === '4');
  for (const name of ['Size and alignment', 'Photo width', 'Start line']) check(`${name} is at least 44px`, (await control(name).boundingBox()).height >= 43.5);
  await control('Size and alignment').selectOption('wide');
  check('wide hides both and keeps what was chosen', await control('Photo width').count() === 0 && await control('Start line').count() === 0 && (await blocks())[0].width === 30 && (await blocks())[0].linesDown === 4);
  await control('Size and alignment').selectOption('left');
  check('and brings them back', await control('Photo width').inputValue() === '30' && await control('Start line').inputValue() === '4');
  const inPreview = () => page.evaluate(() => { const doc = document.getElementById('preview').contentDocument, f = doc?.querySelector('[data-module-id=pic]'), p = doc?.querySelector('[data-module-id=para] p'); if (!f || !p) return null; const s = doc.defaultView.getComputedStyle(f); return { float: s.float, down: Math.round((f.getBoundingClientRect().top - p.getBoundingClientRect().top) / parseFloat(s.lineHeight)), share: f.getBoundingClientRect().width / p.getBoundingClientRect().width }; });
  const note = () => page.locator('#module-fields [data-start-note]').textContent();
  check('a start line that fits says nothing', await note() === '');
  await control('Start line').selectOption('60');
  const said = await note(), limit = photoStarts(await blocks()).get('pic').lines;
  check('a start line too low says where the photo really starts', limit > 4 && said === `Starts at line ${limit}: the text after it is too short for line 60.`, said);
  await control('Start line').selectOption('4');
  check('and the words go when it fits again', await note() === '');
  await page.locator('[data-studio-preview]').first().click();
  await page.waitForFunction(() => document.getElementById('preview').contentDocument?.querySelector('[data-photo-lines]'));
  await page.waitForTimeout(200);
  let shown = await inPreview();
  check('the Preview dialog floats it 4 lines down at about 30%', shown?.float === 'left' && shown.down === 4 && shown.share > 0.27 && shown.share < 0.34, JSON.stringify(shown));
  if (shots) await page.screenshot({ path: path.join(shots, 'editor-preview-1280.png') });
  await page.locator('[data-preview-width=phone]').click();
  await page.waitForTimeout(200);
  shown = await inPreview();
  check('and full width in the phone preview', shown?.float === 'none' && shown.share > 0.98, JSON.stringify(shown));
  await page.locator('[data-preview-close]').click();
  await page.waitForResponse((res) => res.url().endsWith(`/api/admin/drafts/${editing.id}/save`) && res.status() === 200, { timeout: 40000 }).catch(() => {});
  for (let i = 0; i < 100 && !row(editing.id).story_blocks.includes('"linesDown":4'); i++) await new Promise((res) => setTimeout(res, 200));
  check('autosave stores them', row(editing.id).story_blocks.includes('"width":30') && row(editing.id).story_blocks.includes('"linesDown":4'));
  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${BASE}/admin/drafts/${editing.id}`);
    await page.locator('#module-outline [data-select-module]').first().click();
    await control('Start line').waitFor();
    await control('Start line').scrollIntoViewIfNeeded();
    check(`editor fits at ${width}px`, await page.evaluate(() => document.documentElement.scrollWidth - innerWidth <= 1));
    if (shots) await page.screenshot({ path: path.join(shots, `editor-${width}.png`) });
    if (process.env.AXE_JS) {
      await page.addScriptTag({ path: process.env.AXE_JS });
      const found = await page.evaluate(async () => (await window.axe.run({ include: ['#module-fields'] })).violations.map((v) => v.id));
      check(`axe: module fields at ${width}px`, found.length === 0, found.join());
    }
  }
  check('no page errors', errors.length === 0, errors.join(' | '));

  // ---- rolling back ----
  for (const [i, root] of (process.env.ROLLBACK_ROOTS?.split(',') ?? []).entries()) {
    const name = path.basename(root);
    const port = PORT + 2 + i;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-photo-float-old-'));
    db.exec(`VACUUM INTO '${path.join(dir, 'imconnected.db')}'`);
    for (const folder of ['media', 'uploads']) fs.cpSync(path.join(scratch, folder), path.join(dir, folder), { recursive: true });
    const older = serve(root, port, dir); others.push(older);
    const copy = new DatabaseSync(path.join(dir, 'imconnected.db'));
    try {
      must(`${name}: starts on this database`, await ready(port));
      const at = `http://localhost:${port}`;
      const res = await fetch(`${at}/stories/${crops.slug}/`);
      const html = await res.text();
      check(`${name}: the story is shown, as a plain left and right photo`, res.status === 200 && html.includes('data-placement="left">') && !html.includes('data-photo-lines') && html.includes('Synthetic caption'));
      check(`${name}: reading changes nothing stored`, copy.prepare('SELECT story_blocks FROM stories WHERE slug=?').get(crops.slug).story_blocks === stored(crops.slug).story_blocks);
      const oldPost = (url, values) => { const form = new FormData(); for (const [k, v] of Object.entries(values)) form.set(k, String(v)); return fetch(at + url, { method: 'POST', headers: { Origin: at, Cookie: cookie }, body: form, redirect: 'manual' }); };
      const draftRow = (id = crops.id) => copy.prepare('SELECT * FROM drafts WHERE id=?').get(id);
      // An open draft that was saved here with them: looking at it on the older version writes nothing.
      const look = await fetch(`${at}/admin/drafts/${editing.id}`, { headers: { Cookie: cookie } });
      check(`${name}: an open draft opens and looking at it keeps the stored values`, look.status === 200 && !(await look.text()).includes('newer version') && draftRow(editing.id).story_blocks.includes('linesDown'));
      // Publishing it there without any edit reads the modules and writes what that version knows.
      const straight = await oldPost(`/api/admin/drafts/${editing.id}/publish`, { version: draftRow(editing.id).updated_at });
      const editingSlug = draftRow(editing.id).slug;
      check(`${name}: publishing that draft unedited puts it live without them`, straight.status === 303 && !!editingSlug && !/linesDown|"width"/.test(copy.prepare('SELECT story_blocks FROM stories WHERE slug=?').get(editingSlug).story_blocks));
      const open = await oldPost('/api/admin/stories/edit', { slug: crops.slug });
      const editor = await fetch(`${at}/admin/drafts/${crops.id}`, { headers: { Cookie: cookie } });
      check(`${name}: a live story opens for editing`, open.status === 303 && editor.status === 200);
      check(`${name}: the draft made there to edit it has no width or start line`, !/linesDown|"width"/.test(draftRow().story_blocks));
      const sent = JSON.parse(draftRow().story_blocks);
      const saved = await oldPost(`/api/admin/drafts/${crops.id}/save`, { ...fields(crops.id, sent, 'Synthetic crops, saved on the older version'), version: draftRow().updated_at });
      check(`${name}: it saves`, saved.status === 200, String(saved.status));
      check(`${name}: a save there drops width and start line, and keeps the side`, !/linesDown|"width"/.test(draftRow().story_blocks) && draftRow().story_blocks.includes('"placement":"left"'));
      check(`${name}: the live story keeps them until published there`, copy.prepare('SELECT story_blocks FROM stories WHERE slug=?').get(crops.slug).story_blocks.includes('linesDown'));
      const published = await oldPost(`/api/admin/drafts/${crops.id}/publish`, { version: draftRow().updated_at });
      check(`${name}: it publishes, and the live story then has none`, published.status === 303 && !/linesDown|"width"/.test(copy.prepare('SELECT story_blocks FROM stories WHERE slug=?').get(crops.slug).story_blocks));
    } finally {
      older.kill(); copy.close(); fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  console.log(`\n${checks - failures.length} of ${checks} checks passed`);
  if (failures.length) { console.log(failures.join('\n')); process.exitCode = 1; }
} catch (error) {
  console.error(error);
  console.error(logs.join('').slice(-3000));
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
  for (const child of others) child.kill();
  try { db?.close(); } catch { /* closed */ }
  fs.rmSync(scratch, { recursive: true, force: true });
}
