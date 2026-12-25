#!/usr/bin/env node
// The new editor's Markdown converter (issue #221), no browser and no build:
//   node scripts/test-canvas-text.mjs            (SEED=n repeats one run; N=n sets how many samples)
// It holds two rules against the renderer the story page uses (@astrojs/markdown-satteri):
//   1. lossless: every text the converter accepts is written back exactly, and the renderer shows the same structure;
//   2. typed text: whatever is on the screen is written as Markdown that the renderer shows the same way.
import assert from 'node:assert/strict';
import { createSatteriMarkdownProcessor } from '@astrojs/markdown-satteri';
import { parseRich, serializeRich, writeRich, kept, shape, linkHref, isLinkUrl, blockStarter } from '../src/lib/canvas-markdown.ts';
import { escapeHtmlInMarkdown } from '../src/lib/storyfile.ts';

const renderer = await createSatteriMarkdownProcessor({});
const N = Number(process.env.N || 6000);
let seed = Number(process.env.SEED || 221);
const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
const pick = (list) => list[rand(list.length)];
let checks = 0;
const check = (label, ok, detail) => { assert.ok(ok, detail === undefined ? label : `${label}: ${detail}`); checks++; console.log(`PASS ${label}`); };

// ---- the renderer's HTML as a flat list of visible characters with their formats ----
const decode = (s) => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
// The page turns straight quotes into curly ones and -- ... into dashes and an ellipsis; both sides are compared undone.
const plainType = (s) => s.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/—/g, '---').replace(/–/g, '--').replace(/…/g, '...');
function fromHtml(html) {
  const paras = [];
  let cur = null, bold = 0, italic = 0, link = null, links = 0, skip = false;
  for (const m of html.matchAll(/<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/gi)) {
    const [, close, tag, attrs, text] = m;
    if (text !== undefined) {
      if (!cur) { if (text.trim()) return `text outside a paragraph: ${html}`; continue; }
      let value = decode(text);
      if (skip) { value = value.replace(/^\n/, ''); skip = false; }
      for (const c of value) cur.push({ c, b: bold > 0, i: italic > 0, a: link });
      continue;
    }
    if (tag === 'p') { if (close) { paras.push(cur); cur = null; } else cur = []; continue; }
    if (!cur) return `unexpected <${tag}>: ${html}`;
    if (tag === 'strong') bold += close ? -1 : 1;
    else if (tag === 'em') italic += close ? -1 : 1;
    else if (tag === 'br') { cur.push({ c: '\n', br: true }); skip = true; }
    else if (tag === 'a') {
      if (close) link = null;
      else { const href = decode(/href="([^"]*)"/.exec(attrs)?.[1] ?? ''); link = { href, n: ++links }; }
    } else return `unexpected <${tag}>: ${html}`;
  }
  return paras;
}
// An address as typed: the renderer percent-encodes it (sometimes twice over a literal "%").
const norm = (href) => {
  let h = href;
  for (let i = 0; i < 4; i++) h = h.replace(/(%[0-9a-f]{2})+/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } });
  return h.replace(/&lt;/g, '<');
};
/** Formats per visible character, after the renderer's typography is undone and bare web addresses are unlinked. */
function flat(given, keepAuto) {
  // The renderer's own quirk: "<" run into a bare address shows as "&lt;" on the page, whichever editor wrote it.
  const cells = [];
  for (let i = 0; i < given.length; i++) {
    if (given[i].c === '&' && given.slice(i, i + 4).map((x) => x.c).join('') === '&lt;') { cells.push({ ...given[i], c: '<' }); i += 3; } else cells.push(given[i]);
  }
  const out = [];
  let linkText = new Map();
  for (const cell of cells) if (cell.a) linkText.set(cell.a, (linkText.get(cell.a) ?? '') + cell.c);
  for (const cell of cells) {
    let a = cell.a && { ...cell.a, href: cell.a.href.replace(/&lt;/g, '<').replace(/%3C/gi, '<') };
    if (a && !keepAuto) { const t = linkText.get(cell.a); if (a.href === t || a.href === `http://${t}` || a.href === `mailto:${t}` || norm(a.href) === norm(t) || norm(a.href) === norm(`http://${t}`)) a = null; }
    const space = cell.c === ' ' || cell.c === '\t' || cell.c === '\n';
    const value = cell.br !== undefined && cell.br !== false ? '\u0003' : cell.c;
    for (const c of plainType(value)) out.push(`${c}${!space && cell.b ? 'B' : ''}${!space && cell.i ? 'I' : ''}${!space && a ? `A${norm(a.href)}` : ''}`);
  }
  while (out.length && /^[\s\u0003]/.test(out.at(-1))) out.pop();
  while (out.length && /^[\s\u0003]/.test(out[0])) out.shift();
  return out.join('|');
}
async function compare(md, paras) {
  const html = (await renderer.render(escapeHtmlInMarkdown(md))).code;
  const real = fromHtml(html);
  if (typeof real === 'string') return `${JSON.stringify(md)} -> ${real}`;
  const mine = paras.map((p) => flat(p.cells, true)).filter(Boolean);
  const theirs = real.map((cells) => flat(cells, false)).filter(Boolean);
  // A bare address the person linked themselves is unlinked on both sides.
  const mineBare = paras.map((p) => flat(p.cells, false)).filter(Boolean);
  if (JSON.stringify(mine) === JSON.stringify(theirs) || JSON.stringify(mineBare) === JSON.stringify(theirs)) return '';
  return `${JSON.stringify(md)}\n  editor ${JSON.stringify(mine)}\n  page   ${JSON.stringify(theirs)}\n  html ${JSON.stringify(html)}`;
}

// ---- 1. fixed cases ----
const EDITABLE = [
  '', 'Plain words.', 'Two\nlines', 'Hard  \nbreak', 'Hard\\\nbreak', 'One.\n\nTwo.', 'Trailing newline\n', 'a\n\n\n\nb', 'Ends with an empty one\n\n',
  '**bold** and *italic* and _also_ and __too__', '***both***', '**a *b* c**', '*a **b** c*', '**a *b***', 'foo_bar_baz', '#hashtag', 'He said "hello" -- then left...',
  '[a link](https://example.org/x?y=1&z=2) here', '**[bold link](https://example.org)**', '[**inside**](mailto:synthetic@example.invalid)', 'Visit www.example.org today', 'https://example.org/a_b_c',
  'He wrote \\[sic\\] and \\* and \\# twice', '\\- not a list', '1\\. not a list', 'Under &lt;5 &amp; over &gt;2', 'Fish & chips', 'A < B', '<b>not bold</b>', 'Room [B] upstairs', 'Price $5 {{photo 1}}', 'Ünïcode 漢字 🎉 **ça**', 'a * b', 'Sign up at https://example.org/my_form.pdf today', 'See https://example.org/a_', 'A star after www.example.org* stays', '\\[www.example.org]', 'Join at <https://example.org/x> today', 'https://example.org/a[1] and ~ tilde',
];
const NOT_EDITABLE = [
  '## Heading', 'Title\n===', '- item', '+ item', '1. item', '> quote', '```\ncode\n```', 'some `code`', '~~gone~~', 'H~2~O', '![photo](x.png)', '  indented', '    code', 'a | b\n--|--', '---', '***', '___',
  '[x](javascript:alert(1))', '[x](/relative)', '[x](https://a.org "title")', '[note][1]', '[x]: https://a.org', 'a[^1]\n\n[^1]: n', 'a**"q"**b', '**unclosed', 'trailing space ', 'a \n b', 'entity &copy;', 'line\r\nbreak', 'bell\u0007',
];
for (const md of EDITABLE) {
  const paras = parseRich(md);
  assert.ok(paras, `should be editable: ${JSON.stringify(md)}`);
  assert.equal(serializeRich(paras), md, `written back exactly: ${JSON.stringify(md)}`);
  assert.equal(writeRich(paras).text, md, `the editor writes it back exactly: ${JSON.stringify(md)}`);
  assert.equal(await compare(md, paras), '');
}
check(`${EDITABLE.length} fixed texts are editable, written back exactly and shown as the page shows them`, true);
for (const md of NOT_EDITABLE) assert.equal(parseRich(md), null, `should not be editable: ${JSON.stringify(md)}`);
check(`${NOT_EDITABLE.length} fixed texts with anything else in them are left alone`, true);

// ---- 2. lossless, on generated Markdown ----
const BITS = ['a', 'b', 'word', ' ', ' ', ' ', '  ', '\n', '\n\n', '*', '*', '**', '***', '_', '__', '\\', '\\*', '\\[', '\\]', '[', ']', '(', ')', '](', 'https://example.org', 'http://a.b/c_d', 'www.example.org', 'mailto:a@example.invalid', 'a@example.invalid',
  '#', '>', '-', '+', '=', '|', ':', '.', '1', '1.', '!', '?', ',', '"', "'", '--', '...', '&', '&lt;', '&amp;', '&x;', ';', '<', '`', '~', 'é', '漢', '🎉', '\t', '^', '{', '}', '%20', '$'];
let accepted = 0;
const bad = [];
for (let n = 0; n < N * 4; n++) {
  let md = '';
  for (let k = 1 + rand(14); k; k--) md += pick(BITS);
  const paras = parseRich(md);
  if (!paras) continue;
  accepted++;
  if (serializeRich(paras) !== md) bad.push(`not written back: ${JSON.stringify(md)} -> ${JSON.stringify(serializeRich(paras))}`);
  const again = writeRich(paras);
  if (again.text !== md || again.simplified) bad.push(`editor rewrites: ${JSON.stringify(md)} -> ${JSON.stringify(again.text)}`);
  const diff = await compare(md, paras);
  if (diff) bad.push(diff);
  if (bad.length > 4) break;
}
check(`${accepted} of ${N * 4} generated texts were accepted; each is written back exactly and shown the same by the renderer`, !bad.length && accepted > N / 4, bad.join('\n'));

// ---- 3. typed text, on generated screens ----
const TYPED = ['a', 'word', 'b', ' ', ' ', ' ', '*', '_', '[', ']', '(', ')', '\\', '#', '>', '-', '+', '=', '|', ':', '.', '1', '!', '?', ',', '"', "'", '&', ';', 'lt', '<', '`', '~', 'é', '漢', '🎉', 'https://example.org/x_y', 'www.example.org', 'me@example.invalid', '{{photo 1}}', '^', '$', '%'];
const bad2 = [];
let simplified = 0, formatted = 0;
for (let n = 0; n < N; n++) {
  const paras = [];
  const withMarks = n % 2 === 1;
  for (let p = 1 + rand(2); p; p--) {
    let text = '';
    for (let k = 1 + rand(12); k; k--) text += pick(TYPED);
    if (rand(5) === 0) text += '\n' + pick(TYPED) + pick(TYPED);
    const cells = Array.from(text).map((c) => (c === '\n' && rand(2) ? { c, br: '\\' } : { c }));
    if (withMarks) {
      formatted++;
      for (let m = 1 + rand(2); m; m--) {
        const from = rand(cells.length), to = from + 1 + rand(cells.length - from), kind = rand(3);
        const link = { href: pick(['https://example.org/a', 'mailto:x@example.invalid']) };
        for (let k = from; k < to; k++) {
          if (cells[k].c === '\n') continue;
          if (kind === 0) cells[k].b = '**'; else if (kind === 1) cells[k].i = '*'; else cells[k].a = link;
        }
      }
    }
    paras.push({ cells });
  }
  const written = writeRich(paras);
  const back = parseRich(written.text);
  const words = (list) => list.map((p) => plainType(p.cells.map((c) => c.c).join('')).replace(/[ \t]+$/gm, '').replace(/^[ \t\n]+|[ \t\n]+$/g, '').replace(/\n[ \t]+/g, '\n').replace(/\n+/g, '\n')).filter(Boolean).join('\n\n');
  if (!back) { bad2.push(`written but not editable again: ${JSON.stringify(written.text)} from ${JSON.stringify(words(paras))}`); }
  else {
    if (words(back) !== words(paras)) bad2.push(`text changed: ${JSON.stringify(words(paras))} -> ${JSON.stringify(written.text)} -> ${JSON.stringify(words(back))}`);
    const diff = await compare(written.text, back);
    if (diff) bad2.push(diff);
  }
  if (written.simplified) { simplified++; if (!withMarks) bad2.push(`plain text reported as simplified: ${JSON.stringify(written.text)}`); }
  if (bad2.length > 4) break;
}
check(`${N} generated screens (${formatted} paragraphs with formats) are written so the renderer shows the same words and formats`, !bad2.length, bad2.join('\n'));
check(`formats put on arbitrary letters give way where Markdown can't hold them (${simplified} of ${N}), and never the words`, simplified < N / 5, simplified);

// ---- 3b. typed one character at a time, and taken back again with Backspace ----
const TYPINGS = [
  ' https://example.org/my_form.pdf before Friday, and bring a friend.', 'See https://example.org/a_b', 'www.my_site.org is it', 'Join at <https://example.org/x> or [www.example.org] today', '*www.example.org*',
  'http://a.org/~user/x~y and ~more~', 'https://en.example.org/wiki/A_(b)_[c] here', 'https://a.org/*star* **bold?**', '(www.a.org_) [www.b.org] {www.c.org}', 'see https://a.org\\ then', 'www.a.org](x) and [y](z)',
  'mail me_@example.org or a_b@exa_mple.org.', 'https://a.org/a[x](https://b.org) end', 'https://exa_mple.org/_x_ *y*', 'https://a.org_* ~ www.a.org~~', '`code` www.a.org`x', '<www.a.org<b', '1. https://a.org', '- www.a.org', '# https://a.org', '| https://a.org |', 'x https://a.org|y&amp;z=1&b=2',
];
const ADDRESS_BITS = ['https://', 'http://', 'www.', 'example', '.org', '.com', '/', '_', '*', '~', '[', ']', '(', ')', ' ', ' ', 'a', 'b', '?q=1', '&', '&amp;', '.', ',', '!', '\\', '`', '<', '>', '#', '|', '-', '"', "'", ':', ';', '@', '=', '%', '{', '}', '\n'];
const bad4 = [];
let keys = 0;
async function typeThrough(text) {
  const chars = Array.from(text);
  const lengths = [...chars.keys()].map((i) => i + 1);
  for (let i = chars.length - 1; i >= 1; i--) lengths.push(i);
  for (const n of lengths) {
    const cells = chars.slice(0, n).map((c) => ({ c, ...(c === '\n' ? { br: '\\' } : {}) }));
    const out = writeRich([{ cells }]);
    keys++;
    const back = parseRich(out.text);
    const typed = JSON.stringify(chars.slice(0, n).join(''));
    if (!back) { bad4.push(`can't be typed into after ${typed}: ${JSON.stringify(out.text)}`); return; }
    const want = chars.slice(0, n).filter((_, i) => kept(cells)[i]).join('');
    if (back.map((p) => p.cells.map((c) => c.c).join('')).join('') !== want) { bad4.push(`seen differs after ${typed}: ${JSON.stringify(out.text)}`); return; }
    if (writeRich(back).text !== out.text) { bad4.push(`written again differs after ${typed}: ${JSON.stringify(out.text)} -> ${JSON.stringify(writeRich(back).text)}`); return; }
    const diff = await compare(out.text, back);
    if (diff) { bad4.push(diff); return; }
  }
}
for (const text of TYPINGS) await typeThrough(text);
check(`${TYPINGS.length} texts with web addresses, typed and taken back one character at a time, can always be typed into and are shown by the page as typed`, !bad4.length, bad4.slice(0, 6).join('\n'));
for (let n = 0; n < N / 6 && bad4.length < 6; n++) {
  let text = '';
  for (let k = 2 + rand(9); k; k--) text += pick(ADDRESS_BITS);
  await typeThrough(text);
}
check(`${N / 6} random texts full of addresses, ${keys} keys in all: the same`, !bad4.length, bad4.slice(0, 6).join('\n'));

// ---- 4. formats a person would apply ----
const format = (text, word, mark) => {
  const cells = Array.from(text).map((c) => ({ c }));
  const at = text.indexOf(word);
  const link = { href: 'https://example.org' };
  for (let k = at; k < at + word.length; k++) Object.assign(cells[k], mark === 'b' ? { b: '**' } : mark === 'i' ? { i: '*' } : { a: link });
  return writeRich([{ cells }]);
};
assert.deepEqual(format('one two three', 'two', 'b'), { text: 'one **two** three', simplified: false });
assert.deepEqual(format('one two three', ' two ', 'b'), { text: 'one **two** three', simplified: false });
assert.deepEqual(format('one two three', 'two', 'i'), { text: 'one *two* three', simplified: false });
assert.deepEqual(format('one two three', 'two', 'a'), { text: 'one [two](https://example.org) three', simplified: false });
assert.equal(format('Ask.Now', 'Ask.', 'b').text, '**Ask**.Now');
assert.equal(format('say "hi" now', '"hi"', 'b').text, 'say **"hi"** now');
check('bold, italic and link on a selection are written the way a person would write them', true);
assert.equal(linkHref(' https://example.org/a (1) '), 'https://example.org/a%20%281%29');
for (const url of ['javascript:alert(1)', 'data:text/html,x', '//example.org', '/x', 'tel:123', 'ftp://x', 'https://', 'vbscript:x']) assert.equal(linkHref(url), null, url);
assert.ok(isLinkUrl('mailto:a@example.invalid') && !isLinkUrl('https://a b'));
assert.equal(blockStarter('12. x'), 2);
check('only http, https and mailto addresses can be made into links', true);
assert.ok(shape([{ c: 'a' }]) !== shape([{ c: 'a', b: '**' }]));
// Formats on whole words, as people select them: these must be kept.
const WORDS = ['one', 'two,', '"three"', '(four)', 'five.', 'six', 'seven!', '7', 'é漢', 'www.example.org', 'me@example.invalid', 'a*b', '[note]', '#8', 'it\'s', '-', '&', '<9'];
let lost = 0;
const bad3 = [];
for (let n = 0; n < N; n++) {
  const words = Array.from({ length: 2 + rand(8) }, () => pick(WORDS.filter((w) => !(n % 2 && /example/.test(w)))));
  const cells = Array.from(words.join(' ')).map((c) => ({ c }));
  // One or two of bold, italic and a link, each on its own run of words.
  const first0 = rand(3);
  for (const kind of [first0, (first0 + 1 + rand(2)) % 3].slice(0, 1 + rand(2))) {
    const first = rand(words.length), last = first + rand(words.length - first);
    const from = words.slice(0, first).join(' ').length + (first ? 1 : 0), to = words.slice(0, last + 1).join(' ').length;
    const link = { href: 'https://example.org/a' };
    for (let k = from; k < to; k++) { if (kind === 0) cells[k].b = '**'; else if (kind === 1) cells[k].i = '*'; else cells[k].a = link; }
  }
  const written = writeRich([{ cells }]);
  if (written.simplified) { lost++; if (bad3.length < 6) bad3.push(`${JSON.stringify(written.text)} from ${cells.map((c) => c.c + (c.b ? 'B' : '') + (c.i ? 'I' : '') + (c.a ? 'A' : '')).join('')}`); }
  const back = parseRich(written.text);
  if (!back) { bad3.push(`not editable again: ${JSON.stringify(written.text)}`); }
  else { const diff = await compare(written.text, back); if (diff) bad3.push(diff); if (back[0].cells.map((c) => c.c).join('') !== cells.map((c) => c.c).join('')) bad3.push(`text changed ${JSON.stringify(written.text)}`); }
  if (bad3.length > 8) break;
}
check(`formats on whole words (${N} screens) are kept in all but ${lost}; the words always are`, lost <= N / 200 && !bad3.some((b) => /changed|editor|editable/.test(b)), bad3.join('\n'));
// ---- 5. what the canvas does to the module list ----
const ops = await import('../src/lib/canvas-ops.ts');
const { normalizeStoryBlocks, storyBlocksToMarkdown } = await import('../src/lib/story-blocks.ts');
let ids = 0;
const uid = () => `made-${++ids}`;
const base = () => [
  { id: 'p', type: 'text', text: 'Hello world.\n\nSecond **one**.' },
  { id: 'h', type: 'heading', level: 2, text: 'Head' },
  { id: 'l', type: 'list', items: ['a', 'b', 'c'] },
  { id: 'i', type: 'divider' },
  { id: 's', type: 'section', content: [[{ id: 's1', type: 'quote', text: 'Q one' }], [{ id: 's2', type: 'text', text: 'right' }]] },
];
const at = (id, index, offset) => ({ id, index, offset });
const show = (blocks) => blocks.map((b) => (b.content ? b.content.map(show) : [b.type, b.text ?? b.items ?? '']));
const valid = (edit) => { normalizeStoryBlocks(edit.blocks); storyBlocksToMarkdown(edit.blocks); return edit; };
let e = valid(ops.split(base(), at('p', 0, 6), uid));
assert.equal(e.blocks[0].text, 'Hello\n\nworld.\n\nSecond **one**.');
assert.deepEqual(e.caret, at('p', 1, 0));
e = valid(ops.joinBackward(e.blocks, e.caret, uid));
assert.equal(e.blocks[0].text, 'Helloworld.\n\nSecond **one**.');
e = valid(ops.joinBackward(base(), at('h', 0, 0), uid));
assert.deepEqual([e.blocks[1].type, e.blocks[1].text], ['text', 'Head']);
e = valid(ops.split(base(), at('l', 1, 1), uid));
assert.deepEqual(e.blocks[2].items, ['a', 'b', '', 'c']);
e = valid(ops.split(e.blocks, at('l', 2, 0), uid));
assert.deepEqual(show(e.blocks).slice(2, 5), [['list', ['a', 'b']], ['text', ''], ['list', ['c']]]);
e = valid(ops.joinBackward(base(), at('l', 0, 0), uid));
assert.deepEqual(show(e.blocks).slice(2, 4), [['text', 'a'], ['list', ['b', 'c']]]);
e = valid(ops.deleteRange(base(), at('p', 0, 5), at('l', 1, 0), uid));
assert.deepEqual(show(e.blocks).slice(0, 2), [['text', 'Hellob'], ['list', ['c']]]);
e = valid(ops.deleteRange(base(), at('p', 0, 0), at('s2', 0, 5), uid));
assert.ok(e.removed.length && !e.message, 'the parts without words that went are named');
assert.deepEqual(ops.selectedUnits([{ id: 'i', type: 'divider' }, { id: 't', type: 'text', text: 'Words.' }, { id: 'o', type: 'divider' }], at('i', -1, 0), at('o', -1, 0)).map((u) => [u.id, u.start, u.end]), [['t', 0, 6]]);
e = valid(ops.format(base(), at('p', 0, 0), at('p', 1, 10), 'bold'));
assert.equal(e.blocks[0].text, '**Hello world.**\n\n**Second one**.');
e = valid(ops.format(e.blocks, at('p', 0, 0), at('p', 1, 10), 'bold'));
assert.equal(e.blocks[0].text, 'Hello world.\n\nSecond one.');
e = valid(ops.convert(base(), at('p', 1, 0), at('p', 1, 0), 'heading', uid));
assert.deepEqual(show(e.blocks).slice(0, 2), [['text', 'Hello world.'], ['heading', 'Second one.']]);
e = valid(ops.move(base(), at('p', 1, 0), -1, uid));
assert.equal(e.blocks[0].text, 'Second **one**.\n\nHello world.');
e = valid(ops.move(base(), at('p', 1, 0), 1, uid));
assert.deepEqual(show(e.blocks).slice(0, 3), [['text', 'Hello world.'], ['heading', 'Head'], ['text', 'Second **one**.']]);
assert.equal(ops.move(base(), at('p', 0, 0), -1, uid), null);
e = valid(ops.insertBlock(base(), at('p', 0, 0), { id: 'new', type: 'divider' }, uid));
assert.deepEqual(show(e.blocks).slice(0, 3), [['text', 'Hello world.'], ['divider', ''], ['text', 'Second **one**.']]);
e = valid(ops.insertBlock(base(), at('s1', 0, 0), { id: 'sec', type: 'section', content: [[{ id: 'x', type: 'text', text: '' }]] }, uid));
assert.equal(e.blocks.at(-1).id, 'sec');
e = valid(ops.insertPieces(base(), at('p', 0, 6), [{ type: 'para', cells: ops.toCells('new ') }, { type: 'list', items: ['x'] }, { type: 'para', cells: ops.toCells('end ') }], uid));
assert.deepEqual(show(e.blocks).slice(0, 3), [['text', 'Hello new'], ['list', ['x']], ['text', 'end world.\n\nSecond **one**.']]);
assert.deepEqual(e.caret.offset, 4);
const only = ops.remove([{ id: 'i', type: 'divider' }], 'i', uid);
assert.deepEqual(show(only.blocks), [['text', '']]);
check('splitting, joining, deleting, formatting, converting, moving, inserting and pasting give valid modules', true);
assert.equal(ops.editable({ id: 'a', type: 'text', text: '## no' }), false);
assert.equal(ops.editable({ id: 'a', type: 'list', items: ['two\nlines'] }), false);
assert.equal(ops.editable({ id: 'a', type: 'divider' }), false);
const before = JSON.stringify(base());
const input = base();
ops.split(input, at('p', 0, 1), uid); ops.deleteRange(input, at('p', 0, 0), at('h', 0, 2), uid); ops.format(input, at('p', 0, 0), at('p', 0, 3), 'italic');
assert.equal(JSON.stringify(input), before);
check('nothing is changed in place, and only what can be written back exactly is typed into', true);
console.log(`\n${checks} checks passed`);
