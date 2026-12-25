#!/usr/bin/env node
// Dragging on the new editor's page (issue #222): real pointer and touch input against the built server, synthetic data only,
// throwaway DATA_DIR.
//   npm run build
//   [PLAYWRIGHT_ROOT=<folder>] [CHROMIUM_PATH=<browser>] [CHROMIUM_NO_SANDBOX=1] [AXE_JS=<axe.min.js>] [PORT=n]
//   [FONTS=<folder with fonts.css and fonts/>] [ONLY=drag,cancel] [SHOTS=<folder>] [SEEDS=1,2,3]
//   node scripts/test-canvas-drag.mjs
// Parts: drag size keys modules cancel saving files touch tablet compare look fuzz smooth upload held flyers places settle walk roles
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { deflateSync } from 'node:zlib';
import { paragraphsOf, startLimit, widthCh } from '../src/lib/photo-float.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const playwrightRequire = process.env.PLAYWRIGHT_ROOT ? createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json')) : createRequire(import.meta.url);
const { chromium } = (() => {
  for (const spec of ['playwright', '/opt/node22/lib/node_modules/playwright']) { try { return playwrightRequire(spec); } catch { /* try the next */ } }
  throw new Error('Playwright was not found. Install it or set PLAYWRIGHT_ROOT to a folder whose node_modules has it.');
})();
const PORT = Number(process.env.PORT || 4823);
const BASE = `http://localhost:${PORT}`;
const only = (process.env.ONLY || '').split(',').filter(Boolean);
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
if (shots) fs.mkdirSync(shots, { recursive: true });
const fonts = process.env.FONTS ? path.resolve(process.env.FONTS) : '';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-canvas-drag-'));
let checks = 0;
const failures = [];
const check = (label, ok, detail) => {
  if (ok) { checks++; console.log(`PASS ${label}`); } else { failures.push(label); console.log(`FAIL ${label}${detail === undefined ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 6000) => { const end = Date.now() + ms; for (;;) { try { if (await fn()) return true; } catch { /* not yet */ } if (Date.now() > end) return false; await sleep(60); } };

const serverLog = [];
const startServer = () => spawn(process.execPath, ['dist/server/entry.mjs'], {
  cwd: ROOT,
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-canvas-auth-' + 'x'.repeat(32),
    RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', PUBLISH_TOKEN: '', AGENT_API_TOKEN: '', TURNSTILE_SECRET_KEY: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let server;
const boot = () => {
  server = startServer();
  server.stdout.on('data', (d) => serverLog.push(String(d)));
  server.stderr.on('data', (d) => serverLog.push(String(d)));
};
boot();
process.on('exit', () => server.kill());
/** As a deploy does: the process ends and a new one starts on the same data. */
const restart = async () => {
  const gone = new Promise((resolve) => server.once('exit', resolve));
  server.kill();
  await gone;
  boot();
  for (let i = 0; i < 100; i++) { try { if ((await fetch(BASE + '/admin/login')).status) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }
};

let browser, db;
try {
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error(`Built server exited: ${serverLog.join('')}`);
    try { if ((await fetch(BASE + '/admin/login')).status === 200) break; } catch { /* starting */ }
    await sleep(100);
  }
  await fetch(BASE + '/rss.xml');
  db = new DatabaseSync(path.join(scratch, 'imconnected.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  if (!(await until(() => db.prepare("SELECT 1 FROM sqlite_master WHERE name='app_state'").get()))) throw new Error('database not ready');
  db.prepare("INSERT OR REPLACE INTO app_state(key,value,updated_at) VALUES ('git_adopted_at', ?, ?)").run(String(Date.now()), Date.now());
  let seq = 0;
  const person = (name, role = 'editor', access = 'full') => {
    const now = Date.now();
    const id = Number(db.prepare("INSERT INTO users(email,name,role,status,created_at,updated_at,access) VALUES (?,?,?,'active',?,?,?)").run(`canvas-${++seq}@example.invalid`, name, role, now, now, access).lastInsertRowid);
    const token = randomBytes(32).toString('base64url');
    const session = createHash('sha256').update(token).digest('hex');
    db.prepare('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)').run(session, id, now, now, now + 3600_000);
    return { id, token, session, name };
  };
  const editor = person('Synthetic Editor');
  const writer = person('Synthetic Writer', 'editor', 'contributor');
  const post = (url, form, who = editor, headers = {}) => fetch(BASE + url, { method: 'POST', headers: { Origin: BASE, Cookie: `__Host-imc_session=${who.token}`, ...headers }, body: form, redirect: 'manual' });
  const row = (id) => db.prepare('SELECT * FROM drafts WHERE id=?').get(id);
  const fd = (o) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v instanceof Blob ? v : String(v)); return f; };

  async function draft(fields = {}, who = editor) {
    const made = await post('/api/admin/drafts/new', new FormData(), who);
    const id = Number(made.headers.get('location').split('/').pop());
    const body = { version: row(id).updated_at, title: 'Synthetic canvas story', author: 'Synthetic Writer', section: 'news', area: 'conference', date: '2026-12-20', photoLayout: 'one', body: '', ...fields };
    if (fields.storyBlocks) { delete body.body; body.storyBlocks = JSON.stringify(fields.storyBlocks); }
    const res = await post(`/api/admin/drafts/${id}/save`, fd(body), who);
    assert.equal(res.status, 200, `draft save: ${await res.clone().text()}`);
    return id;
  }
  // Synthetic landscape pictures.
  const crcTable = Array.from({ length: 256 }, (_, v) => { for (let i = 0; i < 8; i++) v = v & 1 ? 0xedb88320 ^ v >>> 1 : v >>> 1; return v >>> 0; });
  const png = (width, height, shade) => {
    const chunk = (type, bytes) => {
      const data = Buffer.concat([Buffer.from(type), bytes]); let crc = 0xffffffff;
      for (const b of data) crc = crcTable[(crc ^ b) & 255] ^ crc >>> 8;
      const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length); const sum = Buffer.alloc(4); sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
      return Buffer.concat([size, data, sum]);
    };
    const pixels = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels.set([40 + shade, 100 + Math.round(y / 8), 130 + Math.round(x / 16)], y * (width * 3 + 1) + 1 + x * 3);
    const head = Buffer.alloc(13); head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
  };
  async function addPhotos(id, count = 1, who = editor) {
    for (let i = 0; i < count; i++) {
      const f = new FormData(); f.set('version', String(row(id).updated_at)); f.set('op', 'upload'); f.set('photos', new Blob([png(1400, 900, i * 40)], { type: 'image/png' }), `synthetic-${i}.png`);
      assert.equal((await post(`/api/admin/drafts/${id}/photos`, f, who)).status, 303);
    }
    return db.prepare('SELECT * FROM draft_photos WHERE draft_id=? ORDER BY position').all(id);
  }

  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  const pageErrors = [];
  async function open(who = editor, options = {}) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options });
    await context.addCookies([{ name: '__Host-imc_session', value: who.token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    await context.route('**/*', (r) => {
      const u = new URL(r.request().url());
      // The site's web fonts, from disk, so lines break as readers' do. Without them the fallback face is used.
      if (fonts && u.hostname === 'fonts.googleapis.com') return r.fulfill({ contentType: 'text/css', body: fs.readFileSync(path.join(fonts, 'fonts.css')), headers: { 'Access-Control-Allow-Origin': '*' } });
      if (fonts && u.hostname === 'fonts.gstatic.com') return r.fulfill({ contentType: 'font/woff2', body: fs.readFileSync(path.join(fonts, 'fonts', path.basename(u.pathname))), headers: { 'Access-Control-Allow-Origin': '*' } });
      return u.origin === BASE || u.protocol === 'data:' || u.protocol === 'about:' || u.protocol === 'blob:' ? r.continue() : r.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => pageErrors.push(String(e.stack || e)));
    if (process.env.DBG) page.on('console', (m) => { if (m.text().startsWith('DBG')) console.log(m.text()); });
    return page;
  }
  const F = (page) => page.frameLocator('iframe.cv-frame');
  const frameOf = async (page) => (await (await page.locator('iframe.cv-frame').elementHandle()).contentFrame());
  const ready = async (page) => { await F(page).locator('.article-heading [data-title]').waitFor(); await until(async () => await F(page).locator('#article-body > *').count() > 0); };
  async function canvas(page, id) {
    await page.goto(`${BASE}/admin/drafts/${id}`);
    if ((await page.locator('[data-canvas-toggle]').innerText()).startsWith('Try')) await page.locator('[data-canvas-toggle]').click();
    await ready(page);
  }
  const blocks = (page) => page.evaluate(() => JSON.parse(document.getElementById('story-blocks').value));
  const texts = async (page) => (await blocks(page)).map((b) => b.content ? b.content.map((c) => c.map((x) => x.text ?? x.items ?? x.type)) : b.text ?? b.items ?? b.type);
  const save = async (page) => { await page.locator('#save-btn').click(); return until(() => page.evaluate(() => /Last saved/.test(document.getElementById('save-status').textContent) && !/Saving/.test(document.getElementById('save-status').textContent))); };
  /** Puts the caret at the end (or start) of the nth paragraph, heading or list item. */
  const caretIn = (page, n, at = 'end') => F(page).locator('#article-body [data-unit]').nth(n).evaluate((unit, at) => {
    const doc = unit.ownerDocument; doc.getElementById('article-body').focus();
    const range = doc.createRange(); range.selectNodeContents(unit); if (at === 'end' && unit.lastChild?.nodeName === 'BR' && unit.lastChild.dataset.filler !== undefined) range.setEndBefore(unit.lastChild);
    range.collapse(at === 'start'); doc.getSelection().removeAllRanges(); doc.getSelection().addRange(range);
  }, at);
  const select = (page, n, word) => F(page).locator('#article-body [data-unit]').nth(n).evaluate((unit, word) => {
    const doc = unit.ownerDocument; doc.getElementById('article-body').focus();
    const walk = doc.createTreeWalker(unit, 4);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) { const at = node.nodeValue.indexOf(word); if (at >= 0) { doc.getSelection().setBaseAndExtent(node, at, node, at + word.length); return; } }
    throw new Error('word not found');
  }, word);
  const paste = (page, html, text) => F(page).locator('#article-body').evaluate((host, { html, text }) => {
    const win = host.ownerDocument.defaultView; const data = new win.DataTransfer();
    if (html) data.setData('text/html', html); data.setData('text/plain', text);
    host.dispatchEvent(new win.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, { html, text });
  const note = (page) => page.locator('[data-canvas-note]').innerText();

  const words = (n, from = 0) => Array.from({ length: n }, (_, i) => ['made-up', 'neighbors', 'painted', 'the', 'fellowship', 'hall', 'and', 'shared', 'soup', 'together'][(i + from) % 10]).join(' ') + '.';
  const STORY = (photo, extra = {}) => [
    { id: 'p', type: 'image', photoId: photo, alt: 'A synthetic picture', ...extra },
    { id: 'a', type: 'text', text: `One ${words(60)}\n\nTwo ${words(60, 3)}` },
    { id: 'h', type: 'heading', level: 2, text: 'What happens next' },
    { id: 'b', type: 'text', text: `Three ${words(50, 5)}\n\nFour ${words(40, 7)}` },
  ];
  async function story(count = 1, make = (ids) => STORY(ids[0])) {
    const id = await draft({ body: 'x'.repeat(10), dek: 'A synthetic summary.' });
    const photos = await addPhotos(id, count);
    const ids = photos.map((p) => p.id);
    const res = await post(`/api/admin/drafts/${id}/save`, fd({ version: row(id).updated_at, title: 'Synthetic drag story', author: 'Synthetic Writer', section: 'news', area: 'conference', date: '2026-12-20', photoLayout: 'one', dek: 'A synthetic summary.', storyBlocks: JSON.stringify(make(ids)) }));
    assert.equal(res.status, 200, await res.clone().text());
    return { id, photos: ids };
  }
  /** Where an element of the story page is on the dashboard page. */
  async function box(page, selector, nth = 0) {
    const frame = await page.locator('iframe.cv-frame').boundingBox();
    const inner = await (await frameOf(page)).evaluate(([selector, nth]) => { const r = document.querySelectorAll(selector)[nth].getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; }, [selector, nth]);
    return { x: frame.x + inner.x, y: frame.y + inner.y, width: inner.width, height: inner.height };
  }
  const column = (page) => box(page, '#article-body');
  const figure = (page, n = 0) => box(page, '#article-body .story-module-image a', n);
  const para = (page, n) => box(page, '#article-body p[data-unit]', n);
  /** Picks up at a point and carries to another, in steps, with the mouse still down. */
  async function carry(page, from, to, steps = 12) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps });
    await sleep(80);
  }
  const drop = async (page) => { await page.mouse.up(); await sleep(150); };
  /** Picks up and moves a little, so the page is as it looks in the hand; then aim() at what is there and go. */
  const lift = async (page, from) => { await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(from.x, from.y + 8, { steps: 3 }); await sleep(100); };
  const go = async (page, to, steps = 12) => { await page.mouse.move(to.x, to.y, { steps }); await sleep(100); };
  const lineHeight = async (page) => (await frameOf(page)).evaluate(() => parseFloat(getComputedStyle(document.querySelector('#article-body p[data-unit]')).lineHeight));
  const sorted = (json) => JSON.stringify(JSON.parse(json), (_, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v);
  const scrollTo = async (page, selector) => { await F(page).locator(selector).first().evaluate((el) => { const f = window.frameElement; window.parent.scrollTo(0, window.parent.scrollY + f.getBoundingClientRect().top + el.getBoundingClientRect().top - 220); }); await sleep(80); };
  const image = async (page, id = 'p') => (await blocks(page)).flatMap((b) => [b, ...(b.content ?? []).flat()]).find((b) => b.id === id);
  const shape = async (page) => (await blocks(page)).map((b) => b.type === 'image' ? `image ${b.placement ?? 'column'} ${b.linesDown ?? 0}` : b.type === 'section' ? `section[${b.content.map((c) => c.map((x) => x.type).join()).join('|')}]` : b.type === 'text' ? b.text.split('\n\n').map((p) => p.split(' ')[0]).join('+') : b.type);
  /** Every word of the story, in order: a drag never changes this. */
  const allWords = (list) => list.flatMap((b) => b.content ? b.content.flatMap((c) => allWords(c)) : [b.text ?? (b.items ?? []).join(' ')]).join('\n\n').split(/\s+/).filter(Boolean).join(' ');
  const wordsOf = async (page) => allWords(await blocks(page));
  const live = (page) => page.locator('[data-canvas-live]').textContent();
  const undo = async (page) => { await page.locator('.cv-bar [data-command=undo]').click(); await sleep(120); };

  const parts = {
    async drag() {
      const { id, photos: [photo] } = await story();
      // A caption, description, credit and crop, which a move must leave alone.
      const set = await post(`/api/admin/drafts/${id}/save`, fd({ version: row(id).updated_at, title: 'Synthetic drag story', author: 'Synthetic Writer', section: 'news', area: 'conference', date: '2026-12-20', photoLayout: 'one', photoCredit: 'Synthetic Camera', dek: 'A synthetic summary.', storyBlocks: row(id).story_blocks, [`photo_${photo}_alt`]: 'A described picture', [`photo_${photo}_caption`]: 'A made-up caption', [`photo_${photo}_focalX`]: '20', [`photo_${photo}_focalY`]: '70', [`photo_${photo}_zoom`]: '1.5' }));
      assert.equal(set.status, 200, await set.clone().text());
      const kept = () => JSON.stringify([db.prepare('SELECT * FROM draft_photos WHERE draft_id=?').all(id), row(id).photo_credit]);
      const photo0 = kept();
      const page = await open(editor, { viewport: { width: 1280, height: 2200 } });
      await canvas(page, id);
      await sleep(900);
      const words0 = await wordsOf(page), stored0 = JSON.stringify(await blocks(page));
      const lh = await lineHeight(page);
      await scrollTo(page, '#article-body .story-module-image');
      let fig = await figure(page);
      await lift(page, { x: fig.x + fig.width / 2, y: fig.y + 20 });
      let col = await column(page);
      // Paragraph 2 as it lies with the photo off it.
      const inside = await frameOf(page);
      await go(page, { x: col.x + col.width * .85, y: (await para(page, 0)).y + 100 });
      const two = await para(page, 1);
      await go(page, { x: col.x + col.width * .85, y: two.y + 20 + lh * 2 + 5 });
      const during = await inside.evaluate(() => { const f = document.querySelector('.story-module-image'); return { float: getComputedStyle(f).float, width: f.getBoundingClientRect().width, top: f.querySelector('a').getBoundingClientRect().top }; });
      check('while dragging, the photo floats on the right and the words wrap beside it', during.float === 'right' && during.width < col.width * .6, during);
      check('while dragging, the story and its form field have not changed', JSON.stringify(await blocks(page)) === stored0);
      check('the photo in the hand keeps its caption and crop', await inside.evaluate(() => { const f = document.querySelector('.story-module-image'); return f.querySelector('.photo-caption')?.textContent === 'A made-up caption' && f.querySelector('img').style.objectPosition === '20% 70%' && f.querySelector('img').style.scale === '1.5'; }));
      await drop(page);
      let p = await image(page);
      check('dropped: on the right, two lines down, beside the second paragraph', p.placement === 'right' && p.linesDown === 2 && (await shape(page)).join(' ').startsWith('One image right 2 Two'), [p, await shape(page)]);
      const after = await inside.evaluate(() => document.querySelector('.story-module-image a').getBoundingClientRect().top);
      check('what was seen while dragging is where it is after the drop', Math.abs(after - during.top) < 1.5, { seen: during.top, after });
      check('no word changed', await wordsOf(page) === words0);
      check('the move is announced in plain words', await live(page) === 'Photo moved to the right, beside paragraph 2, 2 lines down.', await live(page));
      await undo(page);
      check('one undo puts it all back', JSON.stringify(await blocks(page)) === stored0, await shape(page));
      await page.locator('.cv-bar [data-command=redo]').click();
      await sleep(120);
      check('and redo moves it again', (await image(page)).placement === 'right');

      // Line by line.
      for (const [by, want] of [[1, 3], [-2, 1], [1, 2]]) {
        await scrollTo(page, '#article-body .story-module-image');
        fig = await figure(page);
        await carry(page, { x: fig.x + fig.width / 2, y: fig.y + 20 }, { x: fig.x + fig.width / 2, y: fig.y + 20 + lh * by }, 6);
        await drop(page);
        check(`dragged ${by} lines: ${want} down`, (await image(page)).linesDown === want, await image(page));
      }

      // Across to the left, down past the heading: re-anchored to the paragraph it starts in.
      await scrollTo(page, '#article-body .story-module-image');
      fig = await figure(page);
      await lift(page, { x: fig.x + fig.width / 2, y: fig.y + 10 });
      col = await column(page);
      // Held at the very end, every paragraph above lies as it does without the photo: that is what to aim at.
      await go(page, { x: col.x + col.width * .15, y: (await column(page)).y + (await column(page)).height - 4 });
      await go(page, { x: col.x + col.width * .15, y: (await para(page, 3)).y + 17 });
      await drop(page);
      p = await image(page);
      check('dragged left past the heading: anchored to the paragraph it starts in', p.placement === 'left' && (await shape(page)).join(' ') === 'One+Two heading Three image left 0 Four', [p, await shape(page)]);
      check('no word changed', await wordsOf(page) === words0);
      check('it says so', await live(page) === 'Photo moved to the left, beside paragraph 4.', await live(page));

      // The middle: across the column, between paragraphs.
      await scrollTo(page, '#article-body .story-module-image');
      fig = await figure(page);
      await lift(page, { x: fig.x + fig.width / 2, y: fig.y + 10 });
      col = await column(page);
      await go(page, { x: col.x + col.width / 2, y: (await column(page)).y + (await column(page)).height - 4 });
      const one = await para(page, 0);
      await go(page, { x: col.x + col.width / 2, y: one.y + one.height - 5 });
      await drop(page);
      p = await image(page);
      check('dragged to the middle: across the column, between the first two paragraphs', !p.placement && !p.linesDown && (await shape(page)).join(' ').startsWith('One image column 0 Two'), [p, await shape(page)]);
      check('it says so', await live(page) === 'Photo moved across the column, before paragraph 2.', await live(page));
      check('the text it left is one module again', (await shape(page)).join(' ') === 'One image column 0 Two heading Three+Four', await shape(page));
      check('no word changed', await wordsOf(page) === words0);

      // Where it cannot start lower, the preview shows where it will really land.
      await scrollTo(page, '#article-body .story-module-image');
      fig = await figure(page);
      await lift(page, { x: fig.x + fig.width / 2, y: fig.y + 10 });
      col = await column(page);
      await go(page, { x: col.x + col.width * .85, y: (await para(page, 2)).y });
      const last = await para(page, 3);
      await go(page, { x: col.x + col.width * .85, y: last.y + last.height - 6 });
      const held = await inside.evaluate(() => document.querySelector('.story-module-image a').getBoundingClientRect().top);
      await drop(page);
      const landed = await inside.evaluate(() => document.querySelector('.story-module-image a').getBoundingClientRect().top);
      p = await image(page);
      const max = await inside.evaluate(() => { const ps = document.querySelectorAll('p[data-unit]'); const last = ps[ps.length - 1]; return Math.round(last.getBoundingClientRect().height / parseFloat(getComputedStyle(last).lineHeight)); });
      check('at the very end it is held higher than the pointer, and the preview already showed that', Math.abs(held - landed) < 1.5 && (p.linesDown ?? 0) < max - 1, { held, landed, p, max });

      // Saved: stored as posted.
      const posted = JSON.stringify(await blocks(page));
      await save(page);
      check('stored as posted', sorted(row(id).story_blocks) === sorted(posted), [row(id).story_blocks, posted]);
      check('caption, description, credit and crop are as they were', kept() === photo0, [photo0, kept()]);
      check('only ordinary image-module fields are stored', Object.keys(JSON.parse(row(id).story_blocks).find((b) => b.type === 'image')).every((k) => ['id', 'type', 'photoId', 'alt', 'placement', 'width', 'linesDown', 'focalX', 'focalY', 'zoom', 'fit', 'fitFill'].includes(k)), row(id).story_blocks);
      await page.context().close();
    },
    async size() {
      const { id } = await story(1, (ids) => STORY(ids[0], { placement: 'right', width: 40 }));
      const page = await open(editor, { viewport: { width: 1280, height: 1600 } });
      await canvas(page, id);
      await sleep(900);
      const inside = await frameOf(page);
      const width = () => inside.evaluate(() => Math.round(document.querySelector('.story-module-image').getBoundingClientRect().width / document.getElementById('article-body').getBoundingClientRect().width * 100));
      const sizer = F(page).locator('.cv-size');
      await F(page).locator('#article-body p[data-unit]').first().click();
      await sleep(150);
      check('no handle while the words are being written', await sizer.isHidden());
      await F(page).locator('.story-module-image a').click();
      await sleep(150);
      const handle = await sizer.boundingBox();
      check('a chosen photo shows a round 44px handle on its inner bottom corner', !!handle && handle.width >= 44 && handle.height >= 44 && handle.x < (await figure(page)).x + 10, handle);
      const col = await column(page);
      const at = { x: handle.x + 22, y: handle.y + 22 };
      // On the right the handle is on the left corner: pulling left makes it larger.
      await carry(page, at, { x: at.x - col.width * .1, y: at.y });
      check('dragging the handle sizes the photo while the text re-wraps', Math.abs(await width() - 50) <= 1, await width());
      check('and nothing is stored until it is let go', (await image(page)).width === 40);
      await drop(page);
      check('let go: the new width, one change', (await image(page)).width === 50, await image(page));
      check('it is said', await live(page) === 'Photo is now 50% of the text width.', await live(page));
      await undo(page);
      check('one undo gives the old width back', (await image(page)).width === 40, await image(page));
      await F(page).locator('.story-module-image a').click();
      await sleep(150);
      const again = await sizer.boundingBox();
      await carry(page, { x: again.x + 22, y: again.y + 22 }, { x: again.x - col.width, y: again.y + 22 });
      await drop(page);
      check('beside words it stops at 55%', (await image(page)).width === 55, await image(page));
      await sizer.focus();
      await page.keyboard.press('ArrowRight');
      await sleep(100);
      check('the arrow keys on the handle size it too', (await image(page)).width === 50, await image(page));
      // The bar's buttons.
      const bar = (name) => page.locator(`.cv-bar [data-command=${name}]`);
      await F(page).locator('.story-module-image a').click();
      await sleep(150);
      check('the bar offers side and size for a photo, each 44px', await (async () => { for (const name of ['left', 'middle', 'right', 'smaller', 'larger']) { const b = await bar(name).boundingBox(); if (!b || b.height < 44 || b.width < 44) return false; } return true; })());
      await bar('smaller').click();
      check('Smaller', (await image(page)).width === 45 || (await image(page)).width === undefined, await image(page));
      await bar('left').click();
      check('Left, and it says where', (await image(page)).placement === 'left' && (await live(page)).startsWith('Photo moved to the left, beside paragraph 1'), [await image(page), await live(page)]);
      check('the pressed side is marked', await bar('left').getAttribute('aria-pressed') === 'true' && await bar('right').getAttribute('aria-pressed') === 'false');
      await bar('middle').click();
      check('Middle takes it across the column', !(await image(page)).placement && !(await image(page)).width, await image(page));
      const ladder = [];
      for (const name of ['smaller', 'larger', 'larger', 'larger', 'smaller', 'smaller']) { await bar(name).click(); await sleep(60); const p = await image(page); ladder.push(p.placement ?? p.width ?? 'column'); }
      check('Smaller and Larger step through column sizes, wide and full width', JSON.stringify(ladder) === JSON.stringify([95, 'column', 'wide', 'full', 'wide', 'column']), ladder);
      await bar('right').click();
      check('Right', (await image(page)).placement === 'right');
      await page.context().close();

      // A flyer stays whole: no side, no size, only up and down.
      const made = await story(1, (ids) => [{ id: 't', type: 'text', text: `One ${words(30)}\n\nTwo ${words(30)}` }, { id: 'p', type: 'flyer', photoId: ids[0] }]);
      const f = await open(editor, { viewport: { width: 1280, height: 2000 } });
      await canvas(f, made.id);
      await sleep(900);
      await F(f).locator('.story-module-image a').click();
      await sleep(150);
      check('a flyer has no size handle and no side or size buttons', await F(f).locator('.cv-size').isHidden() && await f.locator('.cv-bar [data-command=left]').isHidden() && await f.locator('.cv-bar [data-command=smaller]').isHidden());
      const fig = await figure(f);
      await lift(f, { x: fig.x + fig.width / 2, y: fig.y + 10 });
      const col2 = await column(f);
      await go(f, { x: col2.x + col2.width * .05, y: (await para(f, 1)).y - 4 });
      await drop(f);
      const p = await image(f);
      check('dragged to the far left, a flyer only moves between paragraphs and stays whole', p.type === 'flyer' && !p.placement && !p.width && !p.linesDown && (await shape(f)).join(' ') === 'One flyer Two', await shape(f));
      await f.context().close();
    },

    async keys() {
      const { id } = await story();
      const page = await open(editor, { viewport: { width: 1280, height: 1600 } });
      await canvas(page, id);
      await sleep(900);
      const words0 = await wordsOf(page);
      const island = F(page).locator('[data-island]');
      await island.focus();
      const press = async (key) => { await page.keyboard.press(key); await sleep(120); };
      await press('Shift+ArrowRight');
      check('Shift and an arrow moves a chosen photo right', (await image(page)).placement === 'right', await image(page));
      await press('Shift+ArrowDown');
      await press('Shift+ArrowDown');
      check('and down a line at a time', (await image(page)).linesDown === 2, await image(page));
      check('each step is announced', await live(page) === 'Photo moved to the right, beside paragraph 1, 2 lines down.', await live(page));
      await press('Shift+ArrowUp');
      check('and up', (await image(page)).linesDown === 1, await image(page));
      for (let i = 0; i < 40; i++) { await page.keyboard.press('Shift+ArrowDown'); }
      await sleep(400);
      let p = await image(page);
      check('held down, it goes on into the paragraphs after the heading', (await shape(page)).join(' ').includes('image right') && (await shape(page)).indexOf(`image right ${p.linesDown ?? 0}`) > 1, await shape(page));
      check('the focus is still on the photo', await (await frameOf(page)).evaluate(() => !!document.activeElement?.closest('[data-island]')));
      await press('Shift+ArrowDown');
      check('at the bottom it says so', await live(page) === 'As low as it can go.', await live(page));
      for (let i = 0; i < 60; i++) await page.keyboard.press('Shift+ArrowUp');
      await sleep(400);
      check('and all the way up again', (await shape(page)).join(' ') === 'image right 0 One+Two heading Three+Four', await shape(page));
      await press('Shift+ArrowLeft');
      check('left goes through the middle', !(await image(page)).placement, await image(page));
      await press('Shift+ArrowLeft');
      check('to the left', (await image(page)).placement === 'left', await image(page));
      check('no word changed by any of it', await wordsOf(page) === words0);
      await page.locator('.cv-bar [data-command=down]').click();
      await sleep(120);
      check('Move down in the bar is one line for a photo beside words', (await image(page)).linesDown === 1, await image(page));
      await page.keyboard.press('Enter');
      await sleep(120);
      check('and keeps the focus, so it can be pressed again', (await image(page)).linesDown === 2, await image(page));
      await island.focus();
      await press('Alt+Shift+ArrowUp');
      check('Alt+Shift and an arrow does the same', (await image(page)).linesDown === 1, await image(page));
      const drag = page.locator('.cv-bar [data-command=drag]');
      await island.focus();
      await drag.focus();
      await press('ArrowDown');
      check('the arrow keys on the bar’s Drag button move the chosen part, and stay there', (await image(page)).linesDown === 2 && await drag.evaluate((el) => el === document.activeElement), await image(page));
      await drag.press('Enter');
      check('pressing it says how to use it', (await note(page)).startsWith('Drag this onto the page'), await note(page));
      await page.context().close();
    },

    async modules() {
      const made = await story(1, (ids) => [
        { id: 't', type: 'text', text: 'One alpha words here.\n\nTwo beta words here.' },
        { id: 'h', type: 'heading', level: 2, text: 'Heading gamma' },
        { id: 's', type: 'section', content: [[{ id: 'l', type: 'text', text: 'Left words.' }], [{ id: 'r', type: 'text', text: 'Right words.' }]] },
        { id: 'p', type: 'image', photoId: ids[0], alt: 'A synthetic picture', placement: 'right', width: 30 },
        { id: 'z', type: 'text', text: 'Last words of the story.' },
      ]);
      const page = await open(editor, { viewport: { width: 1600, height: 1800 } });
      await canvas(page, made.id);
      await sleep(900);
      const words0 = await wordsOf(page), stored0 = JSON.stringify(await blocks(page));
      const grip = F(page).locator('.cv-gutter .cv-grip').first();
      const unit = (text) => F(page).locator('#article-body [data-unit]').filter({ hasText: text });
      const center = async (locator) => { const b = await locator.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
      const pickUp = async (text) => { await unit(text).hover(); await sleep(60); const g = await center(grip); await lift(page, g); };
      const line = F(page).locator('.cv-line');

      await pickUp('Heading gamma');
      const one = await unit('One alpha').boundingBox();
      await go(page, { x: one.x + 40, y: one.y + one.height + 4 });
      const at = await line.boundingBox();
      check('dragging a part by its handle shows a line where it will land, and changes nothing yet', await line.isVisible() && at.y > one.y && at.y < one.y + one.height + 30 && JSON.stringify(await blocks(page)) === stored0, { at, one });
      await drop(page);
      check('dropped between two paragraphs of one module, which is cut there', (await blocks(page)).map((b) => b.id === 'h' ? 'H' : b.text?.split(' ')[0] ?? b.type).join() === 'One,H,Two,section,image,Last', await blocks(page));
      check('the move is announced', await live(page) === 'Heading moved before paragraph 2.', await live(page));
      check('the line is gone', await line.isHidden());
      await undo(page);
      check('one undo', JSON.stringify(await blocks(page)) === stored0);

      // One paragraph of two, into a column.
      await pickUp('Two beta');
      const left = await unit('Left words').boundingBox();
      await go(page, { x: left.x + 30, y: left.y + left.height + 6 });
      await drop(page);
      let list = await blocks(page);
      check('a paragraph is carried into a column on its own', list[2].type === 'section' || list[1].type === 'section' ? list.find((b) => b.type === 'section').content[0].map((b) => b.text).join() === 'Left words.,Two beta words here.' && list[0].text === 'One alpha words here.' : false, list);
      check('it says which column', /^Paragraph moved .*in column 1|^Paragraph moved in column 1/.test(await live(page)) || (await live(page)).includes('column 1'), await live(page));
      // And out again.
      await pickUp('Two beta');
      const last = await unit('Last words').boundingBox();
      await go(page, { x: last.x + 30, y: last.y + last.height + 20 });
      await drop(page);
      list = await blocks(page);
      check('and out of the column to the end of the story', list.at(-1).text === 'Two beta words here.' && list.find((b) => b.type === 'section').content[0].length === 1, list);
      check('no word was lost or doubled', (await wordsOf(page)).split(' ').sort().join() === words0.split(' ').sort().join(), await wordsOf(page));
      await undo(page); await undo(page);
      check('two undos give the story back', JSON.stringify(await blocks(page)) === stored0);

      // The two columns as one, and the refusal.
      await unit('Left words').hover();
      await sleep(60);
      const both = F(page).locator('.cv-gutter [aria-label="Drag to move both columns"]');
      check('a part in a column offers to move both columns', await both.isVisible());
      await lift(page, await center(both));
      const h = await unit('One alpha').boundingBox();
      await go(page, { x: h.x + 30, y: h.y + 2 });
      await drop(page);
      check('two columns moved to the top', (await blocks(page))[0].type === 'section', await blocks(page));
      await undo(page);
      // A photo dragged over a column takes its width.
      const fig = await figure(page);
      await lift(page, { x: fig.x + fig.width / 2, y: fig.y + 10 });
      const right = await unit('Right words').boundingBox();
      await go(page, { x: right.x + right.width / 2, y: right.y + right.height + 8 });
      const inColumn = await (await frameOf(page)).evaluate(() => { const f = document.querySelector('.story-module-image'); return { float: getComputedStyle(f).float, parent: f.closest('.story-section-column') ? 'column' : 'page' }; });
      check('over a column the preview already shows the photo at the column’s width', inColumn.parent === 'column' && inColumn.float === 'none', inColumn);
      await drop(page);
      const p = await image(page);
      check('dropped into the column: no side, size or line is kept', p && !p.placement && !p.width && !p.linesDown && (await blocks(page)).find((b) => b.type === 'section').content[1].some((b) => b.id === 'p'), await blocks(page));
      check('and it says so', (await live(page)).includes('in column 2') && (await live(page)).includes('column’s width'), await live(page));
      await undo(page);

      // Arrow keys: a part steps into and out of the columns.
      const bar = page.locator('.cv-bar [data-command=drag]');
      await F(page).locator('#article-body [data-unit]').filter({ hasText: 'Heading gamma' }).click();
      await sleep(150);
      await bar.focus();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await sleep(200);
      list = await blocks(page);
      check('the arrow keys carry a part into a column', list.find((b) => b.type === 'section').content[0].some((b) => b.id === 'h'), list);
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowUp');
      await sleep(200);
      check('and back out', (await blocks(page)).some((b) => b.id === 'h'), await blocks(page));
      // Both columns by keyboard.
      await F(page).locator('#article-body [data-unit]').filter({ hasText: 'Left words' }).click();
      await sleep(150);
      await page.locator('.cv-bar [data-command=columns]').focus();
      await page.keyboard.press('ArrowUp');
      await sleep(200);
      check('both columns move with the keyboard', (await blocks(page)).findIndex((b) => b.type === 'section') < 2, await blocks(page));
      await page.context().close();

      // Refusals a module has in the classic editor.
      const two = await story(1, () => [
        { id: 's', type: 'section', content: [[{ id: 'l', type: 'text', text: 'Left words.' }], [{ id: 'r', type: 'text', text: 'Right words.' }]] },
        { id: 's2', type: 'section', content: [[{ id: 'l2', type: 'text', text: 'Second left.' }], [{ id: 'r2', type: 'text', text: 'Second right.' }]] },
      ]);
      const q = await open(editor, { viewport: { width: 1600, height: 1400 } });
      await canvas(q, two.id);
      await sleep(900);
      const before = JSON.stringify(await blocks(q));
      await F(q).locator('#article-body [data-unit]').filter({ hasText: 'Second left' }).hover();
      await sleep(60);
      // A section cannot go in a section: there is simply nowhere in a column for it to land.
      await lift(q, await center(F(q).locator('.cv-gutter [aria-label="Drag to move both columns"]')));
      const inL = await F(q).locator('#article-body [data-unit]').filter({ hasText: 'Left words' }).boundingBox();
      await go(q, { x: inL.x + 20, y: inL.y + inL.height });
      await drop(q);
      check('two columns are never dropped into a column', (await blocks(q)).filter((b) => b.type === 'section').length === 2 && (await blocks(q)).every((b) => b.content.flat().every((c) => c.type !== 'section')), await blocks(q));
      await q.context().close();
      void before;

      // 60 parts: cutting a paragraph module in two has no room.
      const full = await story(1, () => [{ id: 't', type: 'text', text: 'Alpha.\n\nBeta.' }, ...Array.from({ length: 59 }, (_, i) => ({ id: `n${i}`, type: 'heading', level: 2, text: `H${i}` }))]);
      const r = await open(editor, { viewport: { width: 1600, height: 1200 } });
      await canvas(r, full.id);
      await sleep(900);
      await F(r).locator('#article-body [data-unit]').filter({ hasText: 'H0' }).hover();
      await sleep(60);
      await lift(r, await center(F(r).locator('.cv-gutter .cv-grip').first()));
      const alpha = await F(r).locator('#article-body [data-unit]').filter({ hasText: 'Alpha' }).boundingBox();
      const size = (await blocks(r)).length;
      await go(r, { x: alpha.x + 30, y: alpha.y + alpha.height + 2 });
      const why = await F(r).locator('.cv-line').evaluate((el) => [el.dataset.state, el.textContent]);
      check('with 60 parts, a drop that would need one more shows a refused line with the reason', why[0] === 'invalid' && why[1] === 'Not allowed: A story can have up to 60 modules.', why);
      await drop(r);
      check('and the drop does nothing but say it', (await blocks(r)).length === size && (await blocks(r))[1].id === 'n0' && (await note(r)).startsWith('A story can have up to 60'), await note(r));
      await r.context().close();
    },

    async cancel() {
      const { id } = await story();
      const page = await open(editor, { viewport: { width: 1280, height: 1600 } });
      await canvas(page, id);
      await sleep(900);
      const inside = await frameOf(page);
      await caretIn(page, 1);
      await page.keyboard.type(' Typed.');
      await save(page);
      await sleep(600);
      const dom = () => inside.evaluate(() => document.getElementById('article-body').innerHTML.replace(/ (data-current|aria-label|aria-description)="[^"]*"|( data-current)/g, ''));
      const stored = JSON.stringify(await blocks(page)), seen = await dom(), version = row(id).updated_at;
      const restored = async (label) => {
        await sleep(200);
        check(`${label}: the story, the page and the saved draft are exactly as before`, JSON.stringify(await blocks(page)) === stored && await dom() === seen && row(id).updated_at === version && await inside.evaluate(() => !document.documentElement.hasAttribute('data-dragging')) && await page.locator('.cv-ghost').count() === 0, { blocks: await shape(page), same: await dom() === seen });
      };
      const start = async () => {
        await scrollTo(page, '#article-body .story-module-image');
        const fig = await figure(page), col = await column(page);
        await lift(page, { x: fig.x + fig.width / 2, y: fig.y + 10 });
        await go(page, { x: col.x + col.width * .85, y: (await para(page, 0)).y + 60 });
        assert.equal(await inside.evaluate(() => getComputedStyle(document.querySelector('.story-module-image')).float), 'right', 'the drag is under way');
      };
      await start();
      await page.keyboard.press('Escape');
      await restored('Escape');
      check('and it says so', await live(page) === 'Move cancelled.', await live(page));
      await page.mouse.up();
      await restored('letting go after Escape');

      await start();
      await page.evaluate(() => { Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false }); window.dispatchEvent(new Event('blur')); });
      await restored('the window losing the focus');
      await page.evaluate(() => { delete document.hasFocus; });
      await page.mouse.up();

      await start();
      await inside.evaluate(() => document.documentElement.releasePointerCapture(1));
      await page.mouse.move(400, 400);
      await restored('the hold on the pointer being lost');
      await page.mouse.up();

      for (const [label, type, detail] of [['a cancelled pointer', 'pointercancel', { pointerId: 1 }], ['a second finger', 'pointerdown', { pointerId: 99 }]]) {
        await start();
        await inside.evaluate(([type, detail]) => window.dispatchEvent(new PointerEvent(type, { ...detail, bubbles: true })), [type, detail]);
        await restored(label);
        await page.mouse.up();
      }
      await start();
      await page.setViewportSize({ width: 1200, height: 1600 });
      await sleep(200);
      check('a resized window cancels', JSON.stringify(await blocks(page)) === stored && await page.locator('.cv-ghost').count() === 0);
      await page.mouse.up();
      await page.setViewportSize({ width: 1280, height: 1600 });
      await sleep(600);

      await start();
      // The list changes under the drag (as an undo or the sidebar would).
      await page.locator('#blocks-undo').evaluate((el) => el.click());
      await sleep(200);
      check('a change from elsewhere cancels the drag and stands', await page.locator('.cv-ghost').count() === 0 && (await live(page)).length > 0 && !(await image(page)).placement && JSON.stringify(await blocks(page)) !== stored, await shape(page));
      await page.mouse.up();
      await page.locator('#blocks-redo').evaluate((el) => el.click());
      await sleep(900);
      check('(redo brings the typed words back)', JSON.stringify(await blocks(page)) === stored);

      // The caret is where it was.
      await caretIn(page, 1);
      await F(page).locator('.story-module-image a').hover();
      await start();
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await sleep(200);
      await page.keyboard.type('Z');
      check('after a cancel the caret is where the person was writing', (await texts(page))[1].includes('Z') || (await blocks(page)).some((b) => b.text?.includes('Typed.Z')), await texts(page));
      await page.context().close();
    },

    async saving() {
      const { id } = await story();
      const page = await open(editor, { viewport: { width: 1280, height: 1600 } });
      await canvas(page, id);
      await sleep(900);
      await caretIn(page, 0);
      await page.keyboard.type(' Before the drag.');
      const before = JSON.stringify(await blocks(page));
      await scrollTo(page, '#article-body .story-module-image');
      const fig = await figure(page), col = await column(page);
      await lift(page, { x: fig.x + fig.width / 2, y: fig.y + 10 });
      await go(page, { x: col.x + col.width * .85, y: (await para(page, 0)).y + 60 });
      const posts = [];
      page.on('request', (r) => { if (r.url().endsWith('/save')) posts.push(r.postData() ?? ''); });
      await page.evaluate(() => document.getElementById('draft-form').requestSubmit());
      check('a save during a drag stores the story as it was before it', await until(() => JSON.parse(row(id).story_blocks)[1].text.includes('Before the drag.')) && sorted(row(id).story_blocks) === sorted(before), row(id).story_blocks.slice(0, 200));
      await sleep(600);
      check('the answer does not disturb the drag', await (await frameOf(page)).evaluate(() => getComputedStyle(document.querySelector('.story-module-image')).float === 'right') && await page.locator('.cv-ghost').count() === 1);
      await drop(page);
      check('and the drop lands', (await image(page)).placement === 'right');
      await save(page);
      check('which the next save stores', JSON.parse(row(id).story_blocks).some((b) => b.placement === 'right') && posts.length === 2, posts.length);
      // A new drawing from the server arriving in the middle waits for the drag to end.
      await F(page).locator('.story-module-image a').click();
      await page.locator('.cv-bar [data-command=left]').click();
      await scrollTo(page, '#article-body .story-module-image');
      const f2 = await figure(page), c2 = await column(page);
      await lift(page, { x: f2.x + f2.width / 2, y: f2.y + 10 });
      await go(page, { x: c2.x + c2.width * .85, y: f2.y + 10 }, 4);
      await sleep(900);
      await go(page, { x: c2.x + c2.width * .84, y: f2.y + 12 }, 3);
      check('the drag goes on past a redraw of what was just changed', await page.locator('.cv-ghost').count() === 1);
      await drop(page);
      check('and lands', (await image(page)).placement === 'right', await image(page));
      await page.context().close();
    },

    async files() {
      const { id } = await story();
      const page = await open(editor, { viewport: { width: 1280, height: 1600 } });
      await canvas(page, id);
      await sleep(900);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-drop-'));
      const file = (name, bytes) => { const at = path.join(dir, name); fs.writeFileSync(at, bytes); return at; };
      const good = file('synthetic-one.png', png(1400, 900, 90)), good2 = file('synthetic-two.png', png(900, 600, 140));
      const cdp = await page.context().newCDPSession(page);
      /** A real drop of files from the computer, as the browser sends it. */
      async function dropFiles(files, at, extra = {}) {
        const data = { items: [], files, dragOperationsMask: 1, ...extra };
        for (const type of ['dragEnter', 'dragOver', 'drop']) { await cdp.send('Input.dispatchDragEvent', { type, x: Math.round(at.x), y: Math.round(at.y), data }); await sleep(120); }
      }
      let navigated = 0;
      page.on('framenavigated', (f) => { if (f === page.mainFrame()) navigated++; });
      const count = () => db.prepare('SELECT COUNT(*) n FROM draft_photos WHERE draft_id=?').get(id).n;
      const said = () => page.locator('[data-canvas-note]').textContent();
      const spot = async () => { await scrollTo(page, '#article-body p[data-unit]'); const two = await para(page, 1); return { x: two.x + two.width / 2, y: two.y + 4 }; };

      await caretIn(page, 0);
      await page.keyboard.type(' Not yet saved.');
      await dropFiles([good], await spot());
      check('a dropped photo is uploaded and put where it was dropped', await until(async () => count() === 2 && (await blocks(page)).filter((b) => b.type === 'image').length === 2), [count(), await shape(page), await said()]);
      let list = await blocks(page);
      check('between the two paragraphs, as an ordinary photo part', list.map((b) => b.type).join() === 'image,text,image,text,heading,text' && list[2].photoId !== list[0].photoId, await shape(page));
      check('without leaving the page or losing the unsaved words', navigated === 0 && (await wordsOf(page)).includes('Not yet saved.') && JSON.parse(row(id).story_blocks).some((b) => b.text?.includes('Not yet saved.')), navigated);
      check('it is said, with what to add', /^Photo added to the story\. Add a description and caption under Photos\.$/.test(await said()), await said());
      await sleep(900);
      check('the page shows it, and the Photos step has its card with its fields', await (await frameOf(page)).evaluate(() => document.querySelectorAll('.story-module-image img').length === 2) && await page.locator('[data-photo-item]').count() === 2 && await page.locator('[data-photo-caption]').count() === 2);
      const fresh = db.prepare('SELECT * FROM draft_photos WHERE draft_id=? ORDER BY position DESC').get(id);
      await page.locator(`[data-photo-item="${fresh.id}"] details.ed-photo-more`).evaluate((d) => { d.closest('[data-card-body]')?.removeAttribute('hidden'); d.open = true; });
      await page.locator(`input[name="photo_${fresh.id}_caption"]`).fill('A caption typed on the new card');
      await sleep(900);
      check('its caption shows on the page', await (await frameOf(page)).evaluate(() => document.body.textContent.includes('A caption typed on the new card')));
      check('the autosave state still works: Save stores it with the version the upload gave', await save(page) && db.prepare('SELECT caption FROM draft_photos WHERE id=?').get(fresh.id).caption === 'A caption typed on the new card' && await page.locator('#conflict').isHidden());
      check('the new card’s crop control works', await (async () => { await page.locator(`[data-zoom-photo="${fresh.id}"][data-zoom-step="0.1"]`).evaluate((b) => b.click()); return await page.locator(`input[name="photo_${fresh.id}_zoom"]`).inputValue() === '1.1'; })());
      await undo(page); await undo(page);
      await sleep(200);

      await dropFiles([good2, file('synthetic-three.png', png(800, 500, 10))], await spot());
      check('several files: all uploaded and added in order', await until(async () => count() === 4 && (await blocks(page)).filter((b) => b.type === 'image').length === 3), [count(), await shape(page), await said()]);
      check('and said', (await said()).startsWith('2 photos added'), await said());

      const refused = async (label, files, want) => {
        const n = count(), had = JSON.stringify(await blocks(page));
        await page.locator('[data-canvas-note]').evaluate((el) => { el.textContent = ''; });
        await dropFiles(files, await spot());
        await until(async () => want.test(await said()));
        await sleep(200);
        check(`${label}: refused in plain words, nothing added`, want.test(await said()) && count() === n && JSON.stringify(await blocks(page)) === had && navigated === 0, [await said(), count(), n]);
      };
      await refused('a text file', [file('notes.txt', 'synthetic words')], /^Photos must be JPG, PNG, WebP or AVIF images\./);
      await refused('a file that only claims to be a picture', [file('fake.png', 'not a picture at all')], /Photos must be JPG, PNG, WebP or AVIF images|could not be cleaned|not uploaded/i);
      await refused('a file over 10 MB', [file('big.png', Buffer.concat([png(10, 10, 1), Buffer.alloc(11 * 1024 * 1024)]))], /^A photo is larger than 10 MB\./);
      await refused('more photos than a story can have', [good, good2, good].map((f, i) => { const at = path.join(dir, `more-${i}.png`); fs.copyFileSync(f, at); return at; }), /^A story can have up to 6 photos\./);
      await page.context().setOffline(true);
      await caretIn(page, 0);
      await page.keyboard.type(' Typed offline.');
      await refused('offline', [good], /offline|connection|could not be saved/i);
      check('and the words typed offline stay', (await wordsOf(page)).includes('Typed offline.'));
      await page.context().setOffline(false);
      db.prepare('UPDATE drafts SET updated_at = updated_at + 5 WHERE id=?').run(id);
      await refused('a draft someone else changed', [good], /could not be saved|changed/i);
      check('with the usual conflict message', await page.locator('#conflict').isVisible());

      const other = await story();
      await canvas(page, other.id);
      await sleep(900);
      navigated = 0;
      // Issue #223: the side panel holds the photo tray, which takes files; its tabs do not.
      const beside = await page.locator('.ed-tablist').boundingBox();
      await dropFiles([good], { x: beside.x + 40, y: beside.y + 20 });
      await sleep(500);
      check('a file let go beside the story does not open it in place of the editor', navigated === 0 && page.url().endsWith(`/admin/drafts/${other.id}`) && /Drop photos onto the story page/.test(await said()), [page.url(), await said()]);
      const n0 = JSON.stringify(await blocks(page));
      await dropFiles([], await spot(), { items: [{ mimeType: 'text/html', data: '<b>from another page</b><img src="https://example.org/x.png">' }, { mimeType: 'text/plain', data: 'from another page' }] });
      await sleep(400);
      check('text or HTML dragged from another page puts nothing in the story', JSON.stringify(await blocks(page)) === n0 && !(await (await frameOf(page)).evaluate(() => document.body.textContent.includes('from another page'))) && navigated === 0);

      // The panel above the page: press to add, drag to place, and the file chooser.
      await page.locator('.cv-bar [data-command=photos]').click();
      const thumb = page.locator('.cv-thumb').first();
      check('the photo panel lists the story’s photos, 44px or more', await thumb.isVisible() && (await thumb.boundingBox()).height >= 44);
      await caretIn(page, 1);
      await thumb.click();
      check('pressed, a photo is added where the person is writing', await until(async () => (await blocks(page)).filter((b) => b.type === 'image').length === 2), await shape(page));
      await undo(page);
      await scrollTo(page, '#article-body p[data-unit]');
      await page.evaluate(() => window.scrollBy(0, 200));
      await sleep(150);
      const t = await thumb.boundingBox(), col = await column(page);
      check('the panel stays at the top of the window as the page scrolls', t.y > 0 && t.y < 300 && await page.evaluate(() => scrollY) > 200, [t, await page.evaluate(() => scrollY)]);
      await page.mouse.move(t.x + 50, t.y + 30);
      await page.mouse.down();
      await page.mouse.move(col.x + col.width * .85, (await para(page, 1)).y + 80, { steps: 15 });
      await sleep(600);
      const inHand = await (await frameOf(page)).evaluate(() => [...document.querySelectorAll('.story-module-image')].map((f) => [getComputedStyle(f).float, !!f.querySelector('img')]));
      check('dragged from the panel, it is drawn on the page where it would go, as a real photo', inHand.some(([float, img]) => float === 'right' && img), inHand);
      await drop(page);
      const added = (await blocks(page)).filter((b) => b.type === 'image' && b.placement === 'right');
      check('and stays there', added.length === 1 && (await live(page)).startsWith('Image') === false && (await live(page)).includes('added to the right'), [await shape(page), await live(page)]);
      await undo(page);
      const chooser = page.waitForEvent('filechooser');
      await page.locator('[data-tray-choose]').click();
      await (await chooser).setFiles([good2]);
      check('the panel’s button uploads from the computer the same way', await until(async () => db.prepare('SELECT COUNT(*) n FROM draft_photos WHERE draft_id=?').get(other.id).n === 2 && (await blocks(page)).filter((b) => b.type === 'image').length === 2), await said());
      // The Photos step's own thumbnails.
      await page.locator('#photos [data-card-body]').evaluate((el) => { el.removeAttribute('hidden'); });
      await undo(page);
      const card = page.locator('[data-photo-thumb]').first();
      await card.evaluate((el) => { el.loading = 'eager'; return el.decode(); });
      await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await sleep(200);
      const from = await card.boundingBox();
      const end = await column(page);
      await page.mouse.move(from.x + 20, from.y + 20);
      await page.mouse.down();
      await page.mouse.move(end.x + end.width / 2, 400, { steps: 12 });
      await sleep(300);
      await drop(page);
      check('a thumbnail in the Photos step can be carried onto the page', (await blocks(page)).filter((b) => b.type === 'image').length === 2, await shape(page));
      fs.rmSync(dir, { recursive: true, force: true });
      await page.context().close();
    },

    async touch() {
      const { id } = await story(1, (ids) => STORY(ids[0], { placement: 'right', width: 40, linesDown: 2 }));
      const page = await open(editor, { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
      await canvas(page, id);
      await sleep(900);
      const inside = await frameOf(page);
      const cdp = await page.context().newCDPSession(page);
      const touch = (type, points = []) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], i) => ({ x, y, id: i + 1 })) });
      const stroke = async (from, to, { hold = 0, steps = 12, end = true } = {}) => {
        await touch('touchStart', [from]);
        if (hold) await sleep(hold);
        for (let i = 1; i <= steps; i++) { await touch('touchMove', [[from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps]]); await sleep(16); }
        await sleep(120);
        if (end) { await touch('touchEnd'); await sleep(250); }
      };
      const stored = JSON.stringify(await blocks(page));
      await scrollTo(page, '#article-body .story-module-image');
      let fig = await figure(page);
      const y0 = await page.evaluate(() => scrollY);
      await stroke([fig.x + 100, fig.y + 100], [fig.x + 100, fig.y - 150], { steps: 8 });
      await sleep(400);
      check('a swipe across a photo scrolls the page and moves nothing', await page.evaluate(() => scrollY) > y0 + 100 && JSON.stringify(await blocks(page)) === stored, [y0, await page.evaluate(() => scrollY)]);
      await scrollTo(page, '#article-body .story-module-image');
      fig = await figure(page);
      const y1 = await page.evaluate(() => scrollY);
      const p1 = await para(page, 1);
      await stroke([fig.x + 100, fig.y + 100], [fig.x + 100, Math.min(p1.y + p1.height - 20, 640)], { hold: 450, end: false });
      check('a short press picks the photo up, and the page stays put', await page.locator('.cv-ghost').count() === 1 && Math.abs(await page.evaluate(() => scrollY) - y1) < 2, [await page.locator('.cv-ghost').count(), y1, await page.evaluate(() => scrollY)]);
      await touch('touchEnd');
      await sleep(300);
      let p = await image(page);
      check('on a phone it moves between paragraphs and keeps its side and width', p.placement === 'right' && p.width === 40 && !p.linesDown && (await shape(page)).join(' ') !== 'image right 2 One+Two heading Three+Four', [p, await shape(page)]);
      check('and is full width there', await inside.evaluate(() => getComputedStyle(document.querySelector('.story-module-image')).float === 'none'));
      check('the move is announced without a side', /^Photo moved (before|at)/.test(await live(page)), await live(page));
      await F(page).locator('.story-module-image a').tap();
      await sleep(200);
      check('the panel says side and size apply on wider screens', await page.locator('[data-canvas-narrow]').isVisible() && (await page.locator('[data-canvas-narrow]').innerText()).startsWith('Side and size apply on wider screens.'));
      check('no size handle on a phone', await F(page).locator('.cv-size').isHidden());
      await page.locator('.cv-bar [data-command=left]').tap();
      await sleep(200);
      check('a side chosen here is stored, and said to apply on wider screens', (await image(page)).placement === 'left' && (await live(page)).endsWith('It applies on wider screens.'), await live(page));
      check('every control is at least 44px', await page.locator('#canvas-editor button:visible').evaluateAll((l) => l.filter((b) => b.offsetHeight < 44 || b.offsetWidth < 44).map((b) => b.textContent)).then((l) => !l.length));
      check('no sideways scrolling', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

      // Dragging to the bottom edge scrolls.
      await scrollTo(page, '#article-body .story-module-image');
      fig = await figure(page);
      const y2 = await page.evaluate(() => scrollY);
      await stroke([fig.x + 100, fig.y + 60], [fig.x + 100, 690], { hold: 450, end: false });
      await sleep(900);
      const y3 = await page.evaluate(() => scrollY);
      check('held near the bottom, the page scrolls', y3 > y2 + 100, [y2, y3]);
      for (let i = 1; i <= 6; i++) { await touch('touchMove', [[fig.x + 100, 690 - i * 100]]); await sleep(16); }
      await sleep(900);
      check('and near the top it scrolls back', await page.evaluate(() => scrollY) < y3 - 50, [y3, await page.evaluate(() => scrollY)]);
      const before = JSON.stringify(await blocks(page));
      await touch('touchStart', [[fig.x + 100, 90], [200, 400]]);
      await sleep(250);
      check('a second finger cancels', await page.locator('.cv-ghost').count() === 0 && JSON.stringify(await blocks(page)) === before);
      await touch('touchEnd');
      await sleep(300);

      // The bar's handle drags at once, and a part moves by it.
      await F(page).locator('#article-body [data-unit]').filter({ hasText: 'What happens next' }).tap();
      await page.evaluate(() => window.scrollTo(0, 0));
      await scrollTo(page, '#article-body h2');
      const grip = await page.locator('.cv-bar [data-command=drag]').evaluate((el) => { el.scrollIntoView({ inline: 'center', block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
      const three = await para(page, 2);
      await stroke([grip.x, grip.y], [three.x + 40, three.y + three.height + 4], { end: false });
      check('the bar’s handle drags at once, with a line where the part lands', await F(page).locator('.cv-line').isVisible(), await shape(page));
      await touch('touchEnd');
      await sleep(300);
      check('a heading moved by touch', (await shape(page)).join(' ').includes('Three heading Four'), await shape(page));
      await page.context().close();
    },

    async tablet() {
      // A 768px window: the page inside the editor is narrower than the story's breakpoint, so it shows what a narrow
      // reader gets, and a drag there goes between paragraphs.
      const { id } = await story(1, (ids) => STORY(ids[0], { placement: 'left', width: 40 }));
      const page = await open(editor, { viewport: { width: 768, height: 1800 } });
      await canvas(page, id);
      await sleep(900);
      const inside = await frameOf(page);
      const words0 = await wordsOf(page);
      await scrollTo(page, '#article-body .story-module-image');
      const fig = await figure(page);
      await lift(page, { x: fig.x + fig.width / 2, y: fig.y + 20 });
      const col = await column(page);
      await go(page, { x: col.x + col.width * .9, y: col.y + col.height - 4 });
      await go(page, { x: col.x + col.width * .9, y: (await para(page, 1)).y + (await para(page, 1)).height - 10 });
      const during = await inside.evaluate(() => ({ float: getComputedStyle(document.querySelector('.story-module-image')).float, page: innerWidth }));
      await drop(page);
      check('768px: a pointer drag moves the photo between paragraphs at full width and keeps its side', during.page < 768 && during.float === 'none' && (await image(page)).placement === 'left' && (await image(page)).width === 40 && (await shape(page)).join(' ').startsWith('One+Two image left 0') && await wordsOf(page) === words0, [during, await shape(page)]);
      check('768px: said without a side', /^Photo moved before the heading\.$/.test(await live(page)), await live(page));
      check('768px: no sideways scrolling', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await undo(page);
      check('768px: one undo', (await shape(page))[0] === 'image left 0', await shape(page));
      await page.context().close();
    },

    async compare() {
      // Drag to several states, publish a copy of each, and measure the canvas against the story page at three widths.
      for (const [name, act] of [
        ['beside words, some lines down', async (page) => { await page.locator('.cv-bar [data-command=right]').click(); for (let i = 0; i < 3; i++) { await page.locator('.cv-bar [data-command=down]').click(); await sleep(60); } }],
        ['dragged to the left in the third paragraph', async (page) => { await scrollTo(page, '#article-body .story-module-image'); const fig = await figure(page); await lift(page, { x: fig.x + fig.width / 2, y: fig.y + 10 }); const col = await column(page); await go(page, { x: col.x + col.width * .1, y: col.y + col.height - 4 }); await go(page, { x: col.x + col.width * .1, y: (await para(page, 2)).y + 70 }); await drop(page); }],
        ['sized and middle', async (page) => { await page.locator('.cv-bar [data-command=smaller]').click(); await page.locator('.cv-bar [data-command=smaller]').click(); }],
      ]) {
        const make = () => story(1);
        const one = await make();
        const page = await open(editor, { viewport: { width: 1600, height: 1600 } });
        await canvas(page, one.id);
        await sleep(900);
        await F(page).locator('.story-module-image a').click();
        await sleep(150);
        await act(page);
        await sleep(200);
        await save(page);
        const saved = row(one.id).story_blocks;
        assert.equal((await post(`/api/admin/drafts/${one.id}/publish`, fd({ version: row(one.id).updated_at }))).status, 303);
        const slug = row(one.id).slug;
        // A twin with the same parts shows on the canvas what was published.
        const twin = await story(1, (ids) => JSON.parse(saved).map((b) => (b.type === 'image' ? { ...b, photoId: ids[0] } : b)));
        for (const width of [390, 768, 1280]) {
          await page.setViewportSize({ width: width === 1280 ? 1700 : width === 768 ? 1100 : 390, height: 1400 });
          await canvas(page, twin.id);
          await sleep(1100);
          const inside = await frameOf(page);
          const canvasWidth = await inside.evaluate(() => innerWidth);
          const reader = await open(editor, { reducedMotion: 'reduce', viewport: { width: canvasWidth, height: 1400 } });
          await reader.goto(`${BASE}/stories/${slug}/`);
          await reader.addStyleTag({ content: '[data-listen] { display: none !important; }' });
          const measure = (doc) => doc.evaluate(async () => {
            await Promise.all([...document.images].map((i) => { i.loading = 'eager'; return i.decode().catch(() => {}); }));
            await document.fonts.ready;
            const prose = document.getElementById('article-body'), o = prose.getBoundingClientRect();
            const range = document.createRange();
            return [...prose.querySelectorAll('p, h2, .story-module-image, .story-module-image img')].map((el) => {
              const r = el.getBoundingClientRect();
              // Where each line of words begins, so a different wrap shows.
              let lines = '';
              // The leftmost point of each line (the canvas keeps a space the page drops at a line's end).
              if (el.tagName === 'P') { range.selectNodeContents(el); const starts = new Map(); for (const x of range.getClientRects()) { const y = Math.round(x.top - o.top), left = Math.round(x.left - o.left); starts.set(y, Math.min(left, starts.get(y) ?? left)); } lines = JSON.stringify([...starts].sort((m, n) => m[0] - n[0])); }
              return [el.tagName, Math.round(r.left - o.left), Math.round(r.top - o.top), Math.round(r.width), Math.round(r.height), lines];
            });
          });
          const a = await measure(inside), b = await measure(reader);
          const close = (x, y) => (typeof x === 'number' ? Math.abs(x - y) <= 1 : x === y);
          const differ = b.filter((r, i) => !a[i] || r.some((v, j) => !close(v, a[i][j])));
          check(`${name}, story page ${canvasWidth}px wide: the canvas wraps and places everything as the published page does`, a.length === b.length && b.length >= 6 && !differ.length, { differ: differ.slice(0, 2), canvas: a.slice(0, 3) });
          await reader.context().close();
        }
        await page.context().close();
      }
    },

    async look() {
      // Pictures of a drag for the design notes (only with SHOTS), and axe with a photo chosen and the panel open.
      const paint = (ids) => [
        { id: 'p', type: 'image', photoId: ids[0], alt: 'A synthetic picture' },
        { id: 'a', type: 'text', text: 'Members and neighbors of a made-up congregation spent Sunday afternoon painting the fellowship hall, sharing a meal and planning a winter coat drive. This opening paragraph is long enough to show how the words move when a photo floats beside them.\n\nThe second paragraph keeps the sample story going. Pick up the photo and carry it to the other side, further down, or into the middle. The text makes room as you go, so you always see what a reader will see. Let go when it looks right.\n\nEverything on this page is ordinary text. Click a sentence and type. Select a few words to make them bold, or turn the paragraph into a heading. There are no boxes to open first and no separate preview to check.' },
        { id: 'h', type: 'heading', level: 2, text: 'What happens next' },
        { id: 'b', type: 'text', text: 'The sample volunteers plan to finish the trim next week, and the made-up committee meets again after that.' },
      ];
      for (const width of [1280, 390]) {
        const made = await story(1, paint);
        const phone = width === 390;
        const page = await open(editor, phone ? { viewport: { width, height: 780 }, hasTouch: true, isMobile: true } : { viewport: { width, height: 900 } });
        await canvas(page, made.id);
        await sleep(1200);
        await scrollTo(page, '#article-body .story-module-image');
        const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `drag-${width}-${name}.png`) }); };
        const fig = await figure(page);
        const points = [];
        if (phone) {
          const cdp = await page.context().newCDPSession(page);
          const touch = (type, pts = []) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y]) => ({ x, y, id: 1 })) });
          await shot('1-before');
          await touch('touchStart', [[fig.x + 100, fig.y + 40]]);
          await sleep(450);
          let n = 2;
          for (const y of [fig.y + 190, fig.y + 330, 560]) {
            await touch('touchMove', [[fig.x + 100, y]]);
            await sleep(200);
            await shot(`${n++}-carried`);
          }
          await touch('touchEnd');
          await sleep(500);
          await shot('5-dropped');
          await F(page).locator('.story-module-image a').tap();
          await sleep(300);
          await page.evaluate(() => window.scrollTo(0, 0));
          await shot('6-chosen');
        } else {
          await shot('1-before');
          await lift(page, { x: fig.x + fig.width / 2, y: fig.y + 30 });
          const col = await column(page);
          let n = 2;
          for (const [u, y] of [[0.85, fig.y + 60], [0.85, fig.y + 170], [0.12, fig.y + 290]]) {
            await go(page, { x: col.x + col.width * u, y });
            await shot(`${n++}-carried`);
            points.push(u);
          }
          await drop(page);
          await shot('5-dropped');
          await F(page).locator('.story-module-image a').click();
          await sleep(200);
          const handle = await F(page).locator('.cv-size').boundingBox();
          await carry(page, { x: handle.x + 22, y: handle.y + 22 }, { x: handle.x - 60, y: handle.y + 22 });
          await shot('6-sizing');
          await drop(page);
          await page.locator('.cv-bar [data-command=photos]').click();
          await sleep(300);
          await shot('7-panel');
        }
        if (process.env.AXE_JS) {
          if (phone) await page.locator('.cv-bar [data-command=photos]').evaluate((b) => b.click());
          await page.addScriptTag({ content: fs.readFileSync(process.env.AXE_JS, 'utf8') });
          const inside = await frameOf(page);
          await inside.evaluate(fs.readFileSync(process.env.AXE_JS, 'utf8'));
          const run = (context) => window.axe.run(context ? document.getElementById(context) : document, { resultTypes: ['violations'], iframes: false }).then((r) => r.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((x) => x.target.join(' ')).join(', ')}`));
          const a = await inside.evaluate(run), b = await page.evaluate(run, 'canvas-editor');
          check(`${width}px: axe finds nothing in the page or the controls with a photo chosen and the panel open`, !a.length && !b.length, [a, b]);
        }
        await page.context().close();
      }
      const wide = await open(editor, { viewport: { width: 768, height: 900 } });
      const made = await story(1, paint);
      await canvas(wide, made.id);
      await sleep(900);
      await F(wide).locator('.story-module-image a').click();
      await sleep(200);
      check('768px: no sideways scrolling with the photo buttons and panel', await (async () => { await wide.locator('.cv-bar [data-command=photos]').click(); return wide.evaluate(() => document.documentElement.scrollWidth <= innerWidth); })());
      if (shots) await wide.screenshot({ path: path.join(shots, 'drag-768-chosen.png') });
      await wide.context().close();
    },

    async fuzz() {
      // Random drags, buttons, arrows, typing, undo, saves, reloads and editor switches: what is seen, posted, stored and
      // published agree, and words are only ever added by typing.
      const seeds = (process.env.SEEDS || '11,29').split(',').map(Number);
      for (const seed of seeds) {
        let n = seed;
        const random = (max) => { n = (n * 48271) % 2147483647; return n % max; };
        const made = await story(3, (ids) => [
          { id: 'p', type: 'image', photoId: ids[0], alt: 'One', placement: 'right', width: 40 },
          { id: 'a', type: 'text', text: `Alpha ${words(25, seed)}\n\nBravo **bold** ${words(25)} [a link](https://example.org/x)\n\nCharlie ${words(25, 4)}` },
          { id: 'h', type: 'heading', level: 2, text: 'Delta heading' },
          { id: 'l', type: 'list', items: ['Echo item', 'Foxtrot item'] },
          { id: 'q', type: 'quote', text: 'Golf quoted words.\n\nHotel quoted words.' },
          { id: 's', type: 'section', content: [[{ id: 'l1', type: 'text', text: 'India column words.' }], [{ id: 'r1', type: 'image', photoId: ids[1], alt: 'Two' }]] },
          { id: 'i', type: 'image', photoId: ids[2], alt: 'Three', placement: 'left', linesDown: 2 },
          { id: 'z', type: 'text', text: `Juliett ${words(40, 2)}` },
        ]);
        const page = await open(editor, { viewport: { width: 1280, height: 1000 } });
        page.on('dialog', (d) => d.accept());
        await canvas(page, made.id);
        await sleep(900);
        const bag = async () => (await wordsOf(page)).split(' ').sort().join(' ');
        const log = [], changedBy = {};
        const seenBags = new Set([await bag()]);
        let broke = '';
        const captions = () => JSON.stringify(db.prepare('SELECT id, alt, caption, zoom FROM draft_photos WHERE draft_id=? ORDER BY id').all(made.id));
        const photos0 = captions();
        for (let step = 0; step < Number(process.env.STEPS || 45) && !broke; step++) {
          const op = random(12);
          const before = await bag(), was = JSON.stringify(await blocks(page));
          let kind = '';
          try {
            if (op <= 2) { // drag a photo
              kind = 'drag photo';
              const count = await F(page).locator('.story-module-image a').count();
              if (count) {
                const k = random(count);
                await F(page).locator('.story-module-image a').nth(k).evaluate((el) => window.parent.scrollTo(0, window.parent.scrollY + window.frameElement.getBoundingClientRect().top + el.getBoundingClientRect().top - 250));
                await sleep(60);
                const fig = await figure(page, k), col = await column(page);
                await page.mouse.move(fig.x + Math.min(fig.width / 2, 60), fig.y + 15);
                await page.mouse.down();
                for (let m = 0; m <= random(3); m++) await page.mouse.move(col.x + col.width * (random(100) / 100), 120 + random(800), { steps: 3 });
                if (random(5) === 0) { kind += ' escape'; await page.keyboard.press('Escape'); }
                await page.mouse.up();
              }
            } else if (op === 3) { // drag a part by its handle
              kind = 'drag part';
              const units = F(page).locator('#article-body [data-unit]');
              const k = random(await units.count());
              await units.nth(k).evaluate((el) => window.parent.scrollTo(0, window.parent.scrollY + window.frameElement.getBoundingClientRect().top + el.getBoundingClientRect().top - 250));
              await units.nth(k).hover();
              await sleep(80);
              const grip = F(page).locator('.cv-gutter .cv-grip').first();
              if (await grip.isVisible()) {
                const g = await grip.boundingBox(), col = await column(page);
                await carry(page, { x: g.x + 22, y: g.y + 22 }, { x: col.x + col.width * (random(100) / 100), y: 100 + random(850) }, 5);
                await page.mouse.up();
              }
            } else if (op === 4) { // the bar
              kind = 'bar';
              const count = await F(page).locator('.story-module-image a').count();
              if (count && random(3)) await F(page).locator('.story-module-image a').nth(random(count)).evaluate((el) => el.closest('[data-island]').focus());
              else await caretIn(page, random(await F(page).locator('#article-body [data-unit]').count()));
              await sleep(60);
              const name = ['up', 'down', 'left', 'middle', 'right', 'smaller', 'larger'][random(7)];
              const button = page.locator(`.cv-bar [data-command=${name}]`);
              kind += ` ${name}`;
              if (await button.isVisible()) await button.click();
            } else if (op === 5) { // arrows
              kind = 'arrows';
              await caretIn(page, random(await F(page).locator('#article-body [data-unit]').count()));
              await page.locator('.cv-bar [data-command=drag]').focus();
              for (let m = 0; m <= random(3); m++) await page.keyboard.press(random(2) ? 'ArrowDown' : 'ArrowUp');
            } else if (op === 6 || op === 7) { // type a word
              kind = 'type';
              await caretIn(page, random(await F(page).locator('#article-body [data-unit]').count()));
              const token = `Z${seed}x${step}`;
              await page.keyboard.type(` ${token}`);
              await sleep(60);
              const now = await bag();
              if (now !== [...before.split(' '), token].sort().join(' ')) broke = `typing changed other words: ${now}`;
            } else if (op === 8) { kind = 'undo'; await page.locator('.cv-bar [data-command=undo]').click(); }
            else if (op === 9) { kind = 'redo'; await page.locator('.cv-bar [data-command=redo]').click(); }
            else if (op === 10) { // save and look at what is stored
              kind = 'save';
              const posted = JSON.stringify(await blocks(page));
              await save(page);
              await sleep(150);
              if (sorted(row(made.id).story_blocks) !== sorted(posted)) broke = `stored is not what was posted: ${row(made.id).story_blocks} / ${posted}`;
            } else { // switch editors, or reload
              const posted = JSON.stringify(await blocks(page));
              if (random(2)) { kind = 'switch'; await page.locator('[data-canvas-toggle]').click(); await sleep(150); await page.locator('[data-canvas-toggle]').click(); await ready(page); }
              else { kind = 'reload'; await save(page); await page.reload(); await ready(page); await sleep(600); }
              if (sorted(JSON.stringify(await blocks(page))) !== sorted(posted)) broke = `${kind} changed the story`;
            }
          } catch (error) { broke = `${kind}: ${error.message.slice(0, 300)}`; }
          await sleep(120);
          log.push(kind);
          if (JSON.stringify(await blocks(page)) !== was) { const k = kind.split(' ').slice(0, 2).join(' ').replace(/ (up|down|left|middle|right|smaller|larger)$/, ''); changedBy[k] = (changedBy[k] ?? 0) + 1; }
          const now = await bag();
          if (!broke && /^(drag|bar|arrows|save|switch|reload)/.test(kind) && now !== before) broke = `${kind} changed words: ${before} / ${now}`;
          if (!broke && /^(undo|redo)/.test(kind) && !seenBags.has(now)) broke = `${kind} gave words never seen`;
          seenBags.add(now);
          // Seen: every word of the story's paragraphs, headings, lists and quotes is on the page, in the same order.
          const shown = await (await frameOf(page)).evaluate(() => [...document.querySelectorAll('#article-body [data-unit]')].map((u) => u.textContent).join(' ').split(/\s+/).filter(Boolean).join(' '));
          const stored = allWords((await blocks(page)).filter(Boolean)).replace(/\*\*/g, '').replace(/\[a|link\]\(https:\/\/example\.org\/x\)/g, (m) => (m === '[a' ? 'a' : 'link'));
          if (!broke && shown.split(' ').sort().join(' ') !== stored.split(' ').filter(Boolean).sort().join(' ')) broke = `seen is not stored: ${shown} / ${stored}`;
          if (!broke && await (await frameOf(page)).evaluate(() => document.documentElement.hasAttribute('data-dragging'))) broke = 'a drag was left on';
        }
        console.log(`   seed ${seed}: steps that changed the story ${JSON.stringify(changedBy)}`);
        check(`seed ${seed}: the fuzz really moved things`, (changedBy['drag photo'] ?? 0) >= 3 && (changedBy.type ?? 0) >= 2, changedBy);
        check(`seed ${seed}: ${log.length} random steps keep every word, and seen, posted and stored agree`, !broke, `${broke} after ${log.slice(-6).join(', ')}`);
        check(`seed ${seed}: the photos' words and crop are untouched`, captions() === photos0, captions());
        await save(page);
        const posted = JSON.stringify(await blocks(page));
        const res = await post(`/api/admin/drafts/${made.id}/publish`, fd({ version: row(made.id).updated_at }));
        const slug = row(made.id).slug;
        const reader = await open(editor, { viewport: { width: 900, height: 1000 } });
        const answer = slug && await reader.goto(`${BASE}/stories/${slug}/`);
        const pageWords = answer ? await reader.evaluate(() => [...document.querySelectorAll('#article-body p:not(.photo-caption), #article-body h2, #article-body li')].map((u) => u.textContent).join(' ').split(/\s+/).filter(Boolean)) : [];
        const want = (await wordsOf(page)).replace(/\*\*/g, '').replace(/\[a link\]\(https:\/\/example\.org\/x\)/g, 'a link').split(' ');
        check(`seed ${seed}: the published story has every word, and the photos the story has`, res.status === 303 && want.every((w) => pageWords.includes(w)) && await reader.locator('#article-body .story-module-image').count() === (posted.match(/"type":"image"/g) ?? []).length, { status: res.status, missing: want.filter((w) => !pageWords.includes(w)).slice(0, 5) });
        await reader.context().close();
        await page.context().close();
      }
    },

    async smooth() {
      // About twice what was measured (median 2ms of all frames and 3 to 6ms where the page changes; 95th percentile 12
      // and 20 to 27ms). The best of three drags counts, so another program busy for a moment does not fail it.
      const LIMITS = { all: { median: 4, p95: 24 }, changed: { median: 12, p95: 55 } };
      const runs = [];
      for (let attempt = 0; attempt < 3; attempt++) {
        // 60 parts, 20 of them photos (beside words, several lines down), at a quarter of this machine's speed.
        const made = await story(6, (ids) => Array.from({ length: 60 }, (_, i) => (i % 3 === 0 ? { id: `p${i}`, type: 'image', photoId: ids[(i / 3) % 6], alt: 'A synthetic picture', placement: i % 2 ? 'right' : 'left', width: 35, linesDown: 2 }
          : { id: `t${i}`, type: 'text', text: `Paragraph ${i} ${words(36, i)}` })));
        const page = await open(editor, { viewport: { width: 1280, height: 900 } });
        await canvas(page, made.id);
        await sleep(1800);
        const session = await page.context().newCDPSession(page);
        await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        await scrollTo(page, '[data-module-id="p30"] .story-module-image');
        await sleep(500);
        const fig = await figure(page, 10), col = await column(page);
        await lift(page, { x: fig.x + fig.width / 2, y: fig.y + 20 });
        await sleep(600);
        // Each frame of the drag, and the style, layout and paint after it, timed from the frame's first callback to a task after it.
        await page.evaluate(() => {
          const real = window.requestAnimationFrame.bind(window);
          window.__work = [];
          window.requestAnimationFrame = (fn) => real((t) => {
            const start = performance.now();
            fn(t);
            const script = performance.now() - start;
            const channel = new MessageChannel();
            channel.port1.onmessage = () => window.__work.push([script, performance.now() - start]);
            channel.port2.postMessage(0);
          });
        });
        await sleep(400);
        for (let i = 0; i < 120; i++) {
          const t = i / 120;
          await page.mouse.move(col.x + col.width * (0.5 + 0.42 * Math.sin(t * Math.PI * 4)), 250 + 380 * t);
          await sleep(40);
        }
        const work = await page.evaluate(() => window.__work);
        await page.mouse.up();
        await session.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        const stats = (list) => { const s = [...list].sort((a, b) => a - b); return { n: s.length, median: +s[Math.floor(s.length / 2)].toFixed(1), p95: +s[Math.floor(s.length * .95)].toFixed(1), max: +s.at(-1).toFixed(1) }; };
        const run = { all: stats(work.map((w) => w[1])), changed: stats(work.filter((w) => w[0] > 0.6).map((w) => w[1])) };
        runs.push(run);
        console.log(`   4x slower CPU, 60 parts and 20 photos: all frames ${JSON.stringify(run.all)}; frames where the page changed (script and layout) ${JSON.stringify(run.changed)}`);
        await page.context().close();
        if (['all', 'changed'].every((k) => run[k].median <= LIMITS[k].median && run[k].p95 <= LIMITS[k].p95)) break;
      }
      const last = runs.at(-1);
      check('with 60 parts and 20 photos a drag keeps up: median and 95th percentile within about twice today’s', ['all', 'changed'].every((k) => last[k].median <= LIMITS[k].median && last[k].p95 <= LIMITS[k].p95) && last.changed.n > 50, runs);
    },

    async upload() {
      // The upload answers with its own version and photos: nothing else is believed (review of #222).
      const at = /\/api\/admin\/drafts\/\d+\/photos$/;
      const count = (id) => db.prepare('SELECT COUNT(*) n FROM draft_photos WHERE draft_id=?').get(id).n;
      const colleague = async (id) => {
        const r = row(id), b = JSON.parse(r.story_blocks);
        const text = b.find((x) => x.type === 'text'); text.text = 'COLLEAGUE ' + text.text;
        const res = await post(`/api/admin/drafts/${id}/save`, fd({ version: r.updated_at, title: r.title, author: r.author, section: 'news', area: 'conference', date: '2026-12-20', photoLayout: 'one', dek: r.dek, storyBlocks: JSON.stringify(b) }));
        assert.equal(res.status, 200, await res.clone().text());
      };
      const setup = async (who = editor) => {
        const made = await story();
        const page = await open(who, { viewport: { width: 1280, height: 1500 } });
        await canvas(page, made.id);
        await sleep(900);
        await page.locator('.cv-bar [data-command=photos]').click();
        return { ...made, page };
      };
      const picture = png(1200, 800, 60);
      // A real file, so that picking it again is the same file (name, size and time), as it is from a person's disk.
      const pickDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-pick-')), pickFile = path.join(pickDir, 'synthetic-pick.png');
      fs.writeFileSync(pickFile, picture);
      const pick = (page) => page.locator('[data-canvas-tray] input[type=file]').setInputFiles([pickFile]);
      const said = (page) => page.locator('[data-canvas-note]').textContent();
      const images = async (page) => (await blocks(page)).filter((b) => b.type === 'image').length;
      const saveAndSee = async (page) => { await page.locator('#save-btn').click(); await sleep(1200); return { conflict: await page.locator('#conflict').isVisible(), status: await page.locator('#save-status').innerText() }; };

      // What stands between the page and the site: the page's own fetch, so a file body is sent exactly as the page sends it.
      // (A browser route cannot send a file again.) `rule` decides for each upload or check: before, after, instead.
      const net = async (page, rule) => page.evaluate((source) => {
        const real = window.__real ??= window.fetch.bind(window);
        const decide = (0, eval)(`(${source})`);
        window.fetch = (url, init) => (/\/photos$/.test(String(url)) ? decide(() => real(url, init), String(init?.body?.get?.('op') ?? ''), window) : real(url, init));
      }, rule.toString());

      // The route itself.
      {
        const { id } = await story();
        const form = (extra = {}, v = row(id).updated_at) => { const f = fd({ version: v, op: 'upload', upload_id: 'synthetic-upload-0001', ...extra }); f.set('photos', new Blob([picture], { type: 'image/png' }), 's.png'); return f; };
        const old = row(id).updated_at;
        const res = await post(`/api/admin/drafts/${id}/photos`, form(), editor, { Accept: 'application/json' });
        const data = await res.json();
        check('the editor’s upload answers with the app’s JSON: the version its transaction made and the new photos', res.status === 200 && data.ok === true && data.arrived === true && data.updatedAt === row(id).updated_at && data.photos.length === 1 && /^\/api\/admin\/photos\/\d+$/.test(data.photos[0].src), data);
        const again = await (await post(`/api/admin/drafts/${id}/photos`, form({}, old), editor, { Accept: 'application/json' })).json();
        check('the same request again adds nothing and gives the same answer', count(id) === 2 && again.updatedAt === data.updatedAt && again.photos[0].id === data.photos[0].id, [count(id), again]);
        const ask = (uid, v) => post(`/api/admin/drafts/${id}/photos`, fd({ version: v, op: 'upload_check', upload_id: uid }), editor, { Accept: 'application/json' });
        const unchanged = row(id).updated_at, words0 = row(id).story_blocks;
        const known = await (await ask('synthetic-upload-0001', old)).json(), never = await (await ask('synthetic-upload-9999', unchanged)).json(), moved = await ask('synthetic-upload-8888', old);
        check('asked about an upload: arrived, not arrived while nothing changed, otherwise the conflict', known.arrived === true && known.updatedAt === data.updatedAt && never.ok === true && never.arrived === false && moved.status === 409 && (await moved.json()).conflict === true, [known, never]);
        check('“not arrived” moves the version on and nothing else, so it stays true', never.updatedAt === row(id).updated_at && never.updatedAt > unchanged && row(id).story_blocks === words0 && count(id) === 2, [never, unchanged]);
        const given = async (v) => post(`/api/admin/drafts/${id}/photos`, form({ upload_id: 'synthetic-upload-9999' }, v), editor, { Accept: 'application/json' });
        const late = await given(unchanged), sameAgain = await given(row(id).updated_at), asked = await (await ask('synthetic-upload-9999', unchanged)).json();
        check('an upload the page was told did not arrive is refused afterwards, whatever version it carries', late.status === 409 && sameAgain.status === 409 && /given up/.test((await sameAgain.json()).error) && asked.arrived === false && asked.updatedAt === never.updatedAt && count(id) === 2, [late.status, sameAgain.status, asked]);
        const stale = await post(`/api/admin/drafts/${id}/photos`, form({ upload_id: 'synthetic-upload-0002' }, old), editor, { Accept: 'application/json' });
        const staleData = await stale.json();
        check('a stale version is the save’s conflict answer', stale.status === 409 && staleData.ok === false && staleData.conflict === true && /changed|saved/i.test(staleData.lastChange) && count(id) === 2, staleData);
        const mixed = await (await post(`/api/admin/drafts/${id}/photos`, form({ upload_id: 'synthetic-upload-0003' }), editor, { Accept: 'application/json', 'X-Page-User': String(writer.id) })).json();
        const hidden = await post(`/api/admin/drafts/${id}/photos`, form({ upload_id: 'synthetic-upload-0004' }), writer, { Accept: 'application/json' });
        check('another person’s page and a hidden draft are refused as a save is', mixed.reason === 'other_user' && hidden.status === 404 && count(id) === 2, [mixed, hidden.status]);
        const native = await post(`/api/admin/drafts/${id}/photos`, form({ upload_id: 'synthetic-upload-0005' }));
        check('a form post keeps its redirect', native.status === 303 && /n=uploaded/.test(native.headers.get('location')), native.status);
      }

      // Someone else saves just after the upload: their words are never written over.
      for (const name of ['between the upload and its answer', 'between the answer and the card']) {
        const { id, page } = await setup();
        await page.exposeFunction('colleague', () => colleague(id));
        if (name.endsWith('its answer')) await net(page, async (send, op, w) => { const res = await send(); await w.colleague(); return res; });
        else await page.route(/\/admin\/drafts\/\d+$/, async (route) => { if (route.request().resourceType() !== 'document') await colleague(id); return route.continue(); });
        await pick(page);
        const arrived = await until(async () => await images(page) === 2);
        await sleep(400);
        await caretIn(page, 0);
        await page.keyboard.type(' mine');
        const after = await saveAndSee(page);
        check(`a colleague’s save ${name} is not written over: the next save says conflict`, arrived && count(id) === 2 && after.conflict && row(id).story_blocks.includes('COLLEAGUE') && !row(id).story_blocks.includes(' mine') && (await wordsOf(page)).includes('mine'), { arrived, ...after });
        await page.context().close();
      }

      // The answer is lost after the upload went through; or a proxy answers in its place.
      const listen = async (page) => {
        const heard = [];
        await page.exposeFunction('heard', (t) => heard.push(t));
        await page.evaluate(() => { const note = document.querySelector('[data-canvas-note]'); new MutationObserver(() => window.heard(note.textContent)).observe(note, { childList: true, characterData: true, subtree: true }); });
        return heard;
      };
      for (const [name, rule] of [['the answer lost', async (send, op) => { if (op !== 'upload') return send(); await send(); throw new TypeError('lost'); }], ['a proxy’s page for an answer', async (send, op) => { if (op !== 'upload') return send(); await send(); return new Response('<h1>Bad gateway</h1>', { status: 502, headers: { 'Content-Type': 'text/html' } }); }]]) {
        const { id, page } = await setup();
        const heard = await listen(page);
        await net(page, rule);
        await pick(page);
        await until(async () => await images(page) === 2, 12_000);
        await sleep(600);
        check(`${name}: said not to be known, then found, once`, heard.some((t) => t.startsWith('It isn’t known whether the photo arrived')) && !heard.some((t) => /was not uploaded|did not arrive/.test(t)) && count(id) === 2 && await images(page) === 2, [heard, count(id)]);
        await caretIn(page, 0);
        await page.keyboard.type(' typed after');
        const after = await saveAndSee(page);
        check(`${name}: saving goes on, with no conflict`, !after.conflict && row(id).story_blocks.includes('typed after'), after);
        await page.context().close();
      }
      {
        const { id, page } = await setup();
        await net(page, async (send, op) => { if (op !== 'upload') return send(); throw new TypeError('never sent'); });
        await pick(page);
        await until(async () => /did not arrive/.test(await said(page)), 12_000);
        const note = await said(page);
        const after = (await caretIn(page, 0), await page.keyboard.type(' still here'), await saveAndSee(page));
        check('an upload that never arrived is said so, with nothing added and saving as usual', /did not arrive/.test(note) && count(id) === 1 && !after.conflict && row(id).story_blocks.includes('still here'), [note, after]);
        await page.context().close();
      }
      {
        // Lost, and the site cannot be asked for a while.
        const { id, page } = await setup();
        await page.evaluate(() => { window.__cut = true; window.__sent = 0; });
        await net(page, async (send, op, w) => { if (!w.__cut) { if (op === 'upload') w.__sent++; return send(); } if (op === 'upload') { w.__sent++; await send(); } throw new TypeError('offline'); });
        await pick(page);
        await until(async () => /look under Photos/.test(await said(page)), 15_000);
        await caretIn(page, 0);
        await page.keyboard.type(' offline words');
        const stuck = await saveAndSee(page);
        check('while it cannot be asked, saving waits and says it could not save, not that someone else changed the draft', !stuck.conflict && /Could not save/.test(stuck.status) && count(id) === 2 && !row(id).story_blocks.includes('offline words') && (await wordsOf(page)).includes('offline words'), stuck);
        await page.evaluate(() => { window.__cut = false; });
        const after = await saveAndSee(page);
        check('once it can be, the photo is found, its card appears and the words save', !after.conflict && row(id).story_blocks.includes('offline words') && count(id) === 2 && await page.locator('[data-photo-item]').count() === 2, [after, count(id)]);
        await pick(page);
        await until(async () => await images(page) === 2);
        await sleep(600);
        const sent = await page.evaluate(() => window.__sent);
        check('adding the same file again puts that photo on the page and uploads no second copy', count(id) === 2 && await images(page) === 2 && sent === 1, [count(id), await images(page), sent]);
        await page.context().close();
      }

      // A slow upload finishes while the person writes.
      const slow = (page) => net(page, async (send, op) => { if (op === 'upload') await new Promise((r) => setTimeout(r, 1500)); return send(); });
      {
        const { id, page } = await setup();
        await slow(page);
        await pick(page);
        await sleep(200);
        await caretIn(page, 1);
        const typed = ' abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz';
        await page.keyboard.type(typed, { delay: 45 });
        await sleep(900);
        check('a finished upload leaves the caret where the person is writing: every character is there', (await wordsOf(page)).includes(typed.trim()) && await images(page) === 2 && /added to the story/.test(await said(page)), [(await wordsOf(page)).match(/ abc\S*/)?.[0], await images(page)]);
        await page.keyboard.type('Q');
        check('and they are still writing after it', (await wordsOf(page)).includes(typed.trim() + 'Q') && count(id) === 2);
        await page.context().close();
      }
      {
        const { page } = await setup();
        await slow(page);
        await pick(page);
        const title = F(page).locator('[data-title]');
        await title.click();
        await page.keyboard.press('End');
        await page.keyboard.type(' and on', { delay: 20 });
        const added = await until(async () => await images(page) === 2);
        await sleep(400);
        await page.keyboard.type(' still');
        check('the same for the headline', added && await page.locator('#f-title').inputValue() === 'Synthetic drag story and on still', await page.locator('#f-title').inputValue());
        await page.context().close();
      }
      {
        const { page } = await setup();
        await slow(page);
        await pick(page);
        await F(page).locator('#article-body h2').click();
        // Issue #223: a part's settings are opened by the Settings button, not by a tab.
        await page.locator('.cv-bar [data-command=settings]').click();
        const field = page.locator('#module-fields [data-module-field=text]');
        await field.click();
        await page.keyboard.press('End');
        await page.keyboard.type(' and', { delay: 20 });
        const added = await until(async () => await images(page) === 2);
        await sleep(400);
        await page.keyboard.type(' more');
        check('a settings field being typed in keeps the focus and the words', added && (await blocks(page)).find((b) => b.type === 'heading').text === 'What happens next and more', (await blocks(page)).find((b) => b.type === 'heading'));
        await page.context().close();
      }
      {
        // The spot a file was dropped on is remembered by its words, not its number.
        const { page } = await setup();
        await slow(page);
        const cdp = await page.context().newCDPSession(page);
        await scrollTo(page, '#article-body p[data-unit]');
        const two = await para(page, 1);
        for (const type of ['dragEnter', 'dragOver', 'drop']) { await cdp.send('Input.dispatchDragEvent', { type, x: Math.round(two.x + 100), y: Math.round(two.y + 4), data: { items: [], files: [pickFile], dragOperationsMask: 1 } }); await sleep(80); }
        await caretIn(page, 0, 'start');
        await page.keyboard.type('New first');
        await page.keyboard.press('Enter');
        const added = await until(async () => await images(page) === 2);
        await sleep(400);
        check('a photo dropped during a slow upload lands before the words it was dropped on', added && (await shape(page)).join(' ').startsWith('image column 0 New+One image column 0 Two'), await shape(page));
        await page.context().close();
      }
      {
        // What the classic parts of the page say about photos follows.
        const made = await story(1);
        const page = await open(editor, { viewport: { width: 1280, height: 1500 } });
        await canvas(page, made.id);
        await sleep(900);
        await page.locator('.cv-bar [data-command=photos]').click();
        await pick(page);
        await until(async () => await images(page) === 2);
        await sleep(900);
        const now = await page.evaluate(() => ({
          summary: document.querySelector('[data-card-summary="photos"]').textContent,
          publish: document.querySelector('.studio-review-summary div:last-child > strong').textContent,
          problems: [...document.querySelectorAll('.ed-problems li:not([data-problem])')].map((li) => li.textContent).join(),
          handles: [...document.querySelectorAll('[data-photo-item]')].map((li) => !!li.querySelector('[data-photo-handle]:not([hidden])')),
          menu: document.querySelectorAll('#inline-photo-choice option').length, to: document.querySelectorAll('#gallery-photo-end option').length,
          gallery: document.getElementById('insert-inline-gallery').disabled,
        }));
        check('the Photos summary, the Publish tab, the first photo’s Drag handle and the Markdown menus follow an upload', /^2 photos/.test(now.summary) && now.publish === '2 photos' && /2 photos have no description/.test(now.problems) && JSON.stringify(now.handles) === '[true,true]' && now.menu === 3 && now.to === 2 && !now.gallery, now);
        await page.context().close();
      }
    },

    async held() {
      // Keys while something is in the hand.
      const { id } = await story();
      const page = await open(editor, { viewport: { width: 1280, height: 1600 } });
      await canvas(page, id);
      await sleep(900);
      await caretIn(page, 1);
      await page.keyboard.type(' Typed words.');
      await save(page);
      const was = JSON.stringify(await blocks(page));
      const fig = await figure(page), col = await column(page);
      await lift(page, { x: fig.x + fig.width / 2, y: fig.y + 10 });
      await go(page, { x: col.x + col.width * .85, y: fig.y + 300 });
      for (const key of ['Control+z', 'Delete', 'Backspace', 'Enter', 'x', 'Space', 'ArrowDown', 'Tab', 'Control+a', 'Control+v']) {
        await page.keyboard.press(key);
        await sleep(60);
        check(`${key} while dragging changes nothing and the drag goes on`, JSON.stringify(await blocks(page)) === was && await page.locator('.cv-ghost').count() === 1, [await page.locator('.cv-ghost').count(), await shape(page)]);
      }
      await page.keyboard.press('Escape');
      await sleep(150);
      check('Escape cancels', await page.locator('.cv-ghost').count() === 0 && JSON.stringify(await blocks(page)) === was);
      await page.mouse.up();
      await page.keyboard.type('Z');
      check('and typing works again', (await wordsOf(page)).includes('Z'));
      await page.context().close();

      // A browser tool changes the page in the middle of a drag, and a save comes: the trial on screen is never the story.
      const two = await story();
      const p = await open(editor, { viewport: { width: 1280, height: 1600 } });
      await canvas(p, two.id);
      await sleep(900);
      await caretIn(p, 0);
      await p.keyboard.type(' Before.');
      const before = JSON.stringify(await blocks(p));
      const f2 = await figure(p), c2 = await column(p);
      await lift(p, { x: f2.x + f2.width / 2, y: f2.y + 10 });
      await go(p, { x: c2.x + c2.width * .85, y: f2.y + 300 });
      await (await frameOf(p)).evaluate(() => { const all = document.querySelectorAll('#article-body p[data-unit]'), u = all[all.length - 1]; u.firstChild.nodeValue = 'TOOL ' + u.firstChild.nodeValue; document.getElementById('article-body').dispatchEvent(new InputEvent('input', { bubbles: true })); });
      await sleep(100);
      await p.evaluate(() => document.getElementById('draft-form').requestSubmit());
      await sleep(900);
      check('a save during a drag takes nothing from the page', JSON.stringify(await blocks(p)) === before && sorted(row(two.id).story_blocks) === sorted(before) && await p.locator('.cv-ghost').count() === 1 && !/browser tool/.test(await p.locator('[data-canvas-note]').textContent()), [await shape(p), await p.locator('[data-canvas-note]').textContent()]);
      await drop(p);
      check('and after the drop the page shows the story, without the tool’s words', !(await (await frameOf(p)).evaluate(() => document.getElementById('article-body').textContent)).includes('TOOL') && (await image(p)).placement === 'right', await shape(p));
      await p.context().close();

      // No drawing is asked for while something is in the hand, and one already on its way waits.
      const three = await story();
      const q = await open(editor, { viewport: { width: 1280, height: 1600 } });
      await canvas(q, three.id);
      await sleep(1200);
      let draws = 0;
      await q.route('**/canvas', async (route) => { draws++; await sleep(1500); await route.continue(); });
      await F(q).locator('.story-module-image a').click();
      await q.locator('.cv-bar [data-command=left]').click();
      await sleep(600); // the drawing is on its way
      const f3 = await figure(q), c3 = await column(q);
      await lift(q, { x: f3.x + 80, y: f3.y + 20 });
      await go(q, { x: c3.x + c3.width * .85, y: f3.y + 200 });
      // Marked: a drawing put on the page replaces everything around the words.
      await (await frameOf(q)).evaluate(() => { document.querySelector('article.article > :not(#article-body)').dataset.marked = ''; });
      await sleep(2000);
      check('a late drawing waits for the drop', await q.locator('.cv-ghost').count() === 1 && draws === 1 && await F(q).locator('article.article [data-marked]').count() === 1, [await q.locator('.cv-ghost').count(), draws]);
      await q.evaluate(() => { const radio = document.querySelector('input[name=featured]'); radio?.click(); });
      await sleep(3000);
      check('and none is asked for during the drag', draws === 1, draws);
      await drop(q);
      await until(async () => draws >= 2);
      check('then it is drawn', draws >= 2 && (await image(q)).placement === 'right', draws);
      await q.context().close();

      // Forced colors keep the landing line and the handle.
      const four = await story();
      const r = await open(editor, { viewport: { width: 1280, height: 1500 }, forcedColors: 'active' });
      await canvas(r, four.id);
      await sleep(900);
      await F(r).locator('h2[data-unit]').hover();
      await sleep(150);
      const g = await F(r).locator('.cv-gutter .cv-grip').first().boundingBox(), p0 = await para(r, 0);
      await carry(r, { x: g.x + 22, y: g.y + 22 }, { x: p0.x + 200, y: p0.y + 5 });
      const seen = await F(r).locator('.cv-line').evaluate((l) => ({ shown: !l.hidden, line: getComputedStyle(l).backgroundColor, page: getComputedStyle(l.ownerDocument.querySelector('.cv-line').ownerDocument.documentElement).backgroundColor, body: getComputedStyle(l.ownerDocument.body).backgroundColor, adjust: getComputedStyle(l).forcedColorAdjust }));
      check('forced colors: the landing line is drawn in a color of its own', seen.shown && seen.adjust === 'none' && seen.line !== seen.body && !/rgba\(.*, 0\)$/.test(seen.line), seen);
      await drop(r);
      await F(r).locator('.story-module-image a').click();
      await sleep(200);
      const ring = await F(r).locator('.cv-size').evaluate((el) => { const s = getComputedStyle(el, '::after'); return { adjust: s.forcedColorAdjust, border: s.borderTopColor, fill: s.backgroundColor }; });
      check('forced colors: so is the round handle', ring.adjust === 'none' && ring.border !== ring.fill, ring);
      await r.context().close();
    },

    async flyers() {
      // In an announcement the first photo is its flyer, however it got onto the page.
      const id = await draft({ body: 'x'.repeat(10), dek: 'A synthetic summary.' });
      const [ph] = await addPhotos(id, 1);
      const give = async (storyBlocks) => {
        const res = await post(`/api/admin/drafts/${id}/save`, fd({ version: row(id).updated_at, title: 'Synthetic notice', author: 'Synthetic Writer', section: 'news', area: 'conference', date: '2026-12-20', photoLayout: 'one', dek: 'A synthetic summary.', announcementPresent: '1', announcementKind: 'announcement', storyBlocks: JSON.stringify(storyBlocks) }));
        assert.equal(res.status, 200, await res.clone().text());
      };
      const text = { id: 'a', type: 'text', text: `One ${words(60)}\n\nTwo ${words(60)}` };
      await give([text]);
      const page = await open(editor, { viewport: { width: 1280, height: 1600 } });
      await canvas(page, id);
      await sleep(900);
      await page.locator('.cv-bar [data-command=photos]').click();
      await sleep(200);
      const t = await page.locator('.cv-thumb').first().boundingBox(), col = await column(page);
      await page.mouse.move(t.x + 40, t.y + 30);
      await page.mouse.down();
      await go(page, { x: col.x + col.width * .85, y: (await para(page, 1)).y + 60 });
      await sleep(600);
      await go(page, { x: col.x + col.width * .85, y: (await para(page, 1)).y + 62 });
      await drop(page);
      const clean = (b) => b && !b.placement && !b.width && !b.linesDown;
      check('a flyer dragged from the panel is never put beside the words', clean((await blocks(page)).find((b) => b.type === 'image')), await blocks(page));
      await page.context().close();
      // An image part that is the flyer, stored with a side from before: moving it clears it.
      await give([text, { id: 'p', type: 'image', photoId: ph.id, alt: 'A synthetic flyer', placement: 'right', width: 30, linesDown: 4 }, { id: 'z', type: 'text', text: 'Last words.' }]);
      const again = await open(editor, { viewport: { width: 1280, height: 1600 } });
      await canvas(again, id);
      await sleep(900);
      await F(again).locator('.story-module-image a').click();
      await sleep(200);
      check('an image part that is the flyer offers no side or size', await F(again).locator('.story-module-image.story-flyer').count() === 1 && await F(again).locator('.cv-size').isHidden() && await again.locator('.cv-bar [data-command=left]').isHidden() && await again.locator('.cv-bar [data-command=smaller]').isHidden());
      await again.locator('.cv-bar [data-command=up]').click();
      await sleep(300);
      const moved = (await blocks(again)).find((b) => b.type === 'image');
      check('moved, it loses its side, width and line', clean(moved) && (await blocks(again))[0].id !== 'a' || clean(moved) && (await shape(again)).join(' ').startsWith('One image'), await blocks(again));
      await again.context().close();
    },

    async places() {
      // Paragraphs the writer kept apart stay apart, with their ids and spacing.
      for (const spacing of [undefined, 'relaxed']) {
        const o = spacing ? { spacing } : {};
        const made = await story(1, (ids) => [{ id: 'a', type: 'text', text: `Alpha ${words(30)}`, ...o }, { id: 'p', type: 'image', photoId: ids[0], alt: 'A synthetic picture' }, { id: 'b', type: 'text', text: `Bravo ${words(30)}`, ...o }, { id: 'h', type: 'heading', level: 2, text: 'End' }]);
        const page = await open(editor, { viewport: { width: 1280, height: 1600 } });
        await canvas(page, made.id);
        await sleep(900);
        await F(page).locator('.story-module-image a').click();
        await page.locator('.cv-bar [data-command=down]').click();
        await sleep(200);
        const list = await blocks(page);
        check(`a photo moved away leaves two paragraphs that were apart${spacing ? ' (with spacing set)' : ''} as two, with their ids`, list.filter((b) => b.type === 'text').map((b) => b.id).join() === 'a,b' && list.at(-1).id !== 'b', list);
        await page.context().close();
      }
      // A paragraph module cut by a drag, spacing set: still not joined behind the writer's back.
      const spaced = await story(1, (ids) => [{ id: 'a', type: 'text', spacing: 'relaxed', text: `Alpha ${words(30)}\n\nBravo ${words(30)}` }, { id: 'p', type: 'image', photoId: ids[0], alt: 'A synthetic picture' }, { id: 'h', type: 'heading', level: 2, text: 'End' }]);
      const s = await open(editor, { viewport: { width: 1280, height: 1600 } });
      await canvas(s, spaced.id);
      await sleep(900);
      await F(s).locator('.story-module-image a').click();
      for (const name of ['up', 'down']) { await s.locator(`.cv-bar [data-command=${name}]`).click(); await sleep(200); }
      check('halves of a module with spacing set are left as two', (await blocks(s)).filter((b) => b.type === 'text').length === 2, await blocks(s));
      await s.context().close();

      // The start line is never stored lower than the page can give it: long words wrap one to a line in the page's column
      // and two to a line in the estimate, which counts lower.
      let word = 'n';
      while (widthCh(word + 'n') <= 33.1) word += 'n';
      const long = await story(1, (ids) => [{ id: 'p', type: 'image', photoId: ids[0], alt: 'A synthetic picture', placement: 'right', width: 25 }, { id: 't', type: 'text', text: Array(8).fill(word).join(' ') }, { id: 'h', type: 'heading', level: 2, text: 'End' }]);
      const q = await open(editor, { viewport: { width: 1280, height: 1600 } });
      await canvas(q, long.id);
      await sleep(900);
      const limit = startLimit(paragraphsOf(Array(8).fill(word).join(' ')).texts);
      const lines = await (await frameOf(q)).evaluate(() => { const u = document.querySelector('p[data-unit]'); return Math.round(u.getBoundingClientRect().height / parseFloat(getComputedStyle(u).lineHeight)); });
      const lh = await lineHeight(q);
      const fig = await figure(q);
      await lift(q, { x: fig.x + 30, y: fig.y + 10 });
      await go(q, { x: fig.x + 30, y: fig.y + 10 + lh * (lines - 1) });
      await drop(q);
      check('dragged to the last line, the stored start line is the one the page can give', limit < lines - 2 && (await image(q)).linesDown === limit, { limit, lines, image: await image(q) });
      await q.context().close();

      // A photo's size goes when it enters a column, whether it had a side or not.
      for (const [name, extra] of [['a width and no side', { width: 60 }], ['a wide photo', { placement: 'wide' }]]) {
        const made = await story(1, (ids) => [{ id: 'p', type: 'image', photoId: ids[0], alt: 'A synthetic picture', ...extra }, { id: 's', type: 'section', content: [[{ id: 'l', type: 'text', text: 'Left words.' }], [{ id: 'r', type: 'text', text: 'Right words.' }]] }]);
        const page = await open(editor, { viewport: { width: 1600, height: 1800 } });
        await canvas(page, made.id);
        await sleep(900);
        const f = await figure(page);
        await lift(page, { x: f.x + f.width / 2, y: f.y + 10 });
        const c = await column(page);
        await go(page, { x: c.x + c.width / 2, y: c.y + c.height - 4 });
        const right = await F(page).locator('#article-body [data-unit]').filter({ hasText: 'Right words' }).boundingBox();
        await go(page, { x: right.x + right.width / 2, y: right.y + right.height + 8 });
        await drop(page);
        const p = await image(page);
        check(`${name}: in a column it keeps no size`, (await blocks(page)).find((b) => b.type === 'section')?.content[1].some((b) => b.id === 'p') && !p.width && !p.placement && !p.linesDown, await blocks(page));
        check(`${name}: and the story saves`, await save(page) && JSON.parse(row(made.id).story_blocks).some((b) => b.type === 'section'));
        await page.context().close();
      }
    },

    async settle() {
      // The lost-upload paths that meet each other (second review of #222).
      const count = (id) => db.prepare('SELECT COUNT(*) n FROM draft_photos WHERE draft_id=?').get(id).n;
      const pickDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-settle-')), pickFile = path.join(pickDir, 'same.png');
      fs.writeFileSync(pickFile, png(900, 600, 60));
      const net = (page, rule) => page.evaluate((source) => {
        const real = window.__real ??= window.fetch.bind(window);
        const decide = (0, eval)(`(${source})`);
        window.fetch = (url, init) => (/\/photos$/.test(String(url)) ? decide(() => real(url, init), String(init?.body?.get?.('op') ?? ''), window) : real(url, init));
      }, rule.toString());
      const setup = async (who = editor) => {
        const made = await story();
        const page = await open(who, { viewport: { width: 1280, height: 1500 } });
        await canvas(page, made.id);
        await sleep(900);
        await page.locator('.cv-bar [data-command=photos]').click();
        return { ...made, page };
      };
      const pick = (page) => page.locator('[data-canvas-tray] input[type=file]').setInputFiles([pickFile]);
      const said = (page) => page.locator('[data-canvas-note]').textContent();
      const status = (page) => page.locator('#save-status').innerText();
      const press = (page) => page.locator('#save-btn').click();
      const lostWhile = (send, op, w) => { if (!w.__cut) return send(); if (op === 'upload') return send().then(() => { throw new TypeError('lost'); }); return Promise.reject(new TypeError('offline')); };
      const unsure = async () => {
        const made = await setup();
        await made.page.evaluate(() => { window.__cut = true; });
        await net(made.page, lostWhile);
        await pick(made.page);
        await until(async () => /look under Photos/.test(await said(made.page)), 15_000);
        await made.page.evaluate(() => { window.__cut = false; });
        return made;
      };

      // Save and the same file at the same moment.
      {
        const { id, page } = await unsure();
        await net(page, async (send, op) => { if (op === 'upload_check') await new Promise((r) => setTimeout(r, 900)); return send(); });
        await caretIn(page, 0);
        await page.keyboard.type(' ONE');
        await pick(page);
        await press(page);
        await sleep(300);
        check('a save that is still waiting does not say “Last saved”', /Saving/.test(await status(page)) && !row(id).story_blocks.includes('ONE'), await status(page));
        await sleep(3200);
        await caretIn(page, 0);
        await page.keyboard.type(' TWO');
        await press(page);
        await sleep(1500);
        check('Save and the same file at once: one photo, and saving goes on working', count(id) === 2 && row(id).story_blocks.includes('ONE') && row(id).story_blocks.includes('TWO') && /Last saved/.test(await status(page)) && (await blocks(page)).filter((b) => b.type === 'image').length === 2, [count(id), await status(page), row(id).story_blocks.includes('TWO')]);
        await page.context().close();
      }
      // Something thrown in the middle of a save.
      for (const [name, breakIt] of [['while the form is read', () => { const Real = window.FormData; window.FormData = class { constructor() { window.FormData = Real; throw new Error('synthetic'); } }; }], ['while the answer is used', () => { const real = window.Date.prototype.toLocaleTimeString; window.Date.prototype.toLocaleTimeString = function () { window.Date.prototype.toLocaleTimeString = real; throw new Error('synthetic'); }; }]]) {
        const { id, page } = await setup();
        await caretIn(page, 0);
        await page.keyboard.type(' first');
        await page.evaluate(breakIt);
        await press(page);
        await sleep(900);
        const told = await status(page);
        await caretIn(page, 0);
        await page.keyboard.type(' second');
        await press(page);
        await sleep(1200);
        check(`an error ${name}: said as “Could not save”, and the next save saves`, /Could not save/.test(told) && /Last saved/.test(await status(page)) && row(id).story_blocks.includes('first') && row(id).story_blocks.includes('second'), [told, await status(page)]);
        await page.context().close();
      }
      // The upload is still on its way when the page is told it did not arrive.
      {
        const { id, page } = await setup();
        await net(page, async (send, op, w) => { if (op !== 'upload') return send(); setTimeout(() => { send().then(async (r) => { w.__late = [r.status, await r.clone().text()]; }); }, 3000); throw new TypeError('cut'); });
        await pick(page);
        await until(async () => /did not arrive/.test(await said(page)), 12_000);
        await until(async () => await page.evaluate(() => !!window.__late), 12_000);
        const late = await page.evaluate(() => window.__late);
        await caretIn(page, 0);
        await page.keyboard.type(' after');
        await press(page);
        await sleep(1200);
        check('a delivery that comes after “did not arrive” is refused: what was said stays true', late[0] === 409 && count(id) === 1 && /Last saved/.test(await status(page)) && row(id).story_blocks.includes('after') && await page.locator('#conflict').isHidden(), [late, count(id)]);
        await page.context().close();
      }
      // The same with the server restarted before the question, or before the late delivery.
      for (const when of ['before the question', 'before the late delivery']) {
        const { id, page } = await setup();
        await page.exposeFunction('restartSite', restart);
        await net(page, async (send, op, w) => {
          if (op === 'upload') { w.__deliver = send; if (w.__when === 'before the question') await w.restartSite(); throw new TypeError('cut'); }
          return send();
        });
        await page.evaluate((w) => { window.__when = w; }, when);
        await pick(page);
        await until(async () => /did not arrive/.test(await said(page)), 20_000);
        if (when === 'before the late delivery') await restart();
        const late = await page.evaluate(async () => { const r = await window.__deliver(); return [r.status, await r.text()]; });
        await caretIn(page, 0);
        await page.keyboard.type(' after');
        await press(page);
        await sleep(1200);
        check(`server restarted ${when}: the late delivery still does not get in, and saving goes on`, late[0] === 409 && count(id) === 1 && row(id).story_blocks.includes('after') && await page.locator('#conflict').isHidden(), [late, count(id), await status(page)]);
        await page.context().close();
      }
      // Asking while not signed in proves nothing.
      for (const [name, lose, back] of [['two-step wanted', (who) => db.prepare('UPDATE sessions SET mfa_passed=0 WHERE id=?').run(who.session), (who) => db.prepare('UPDATE sessions SET mfa_passed=1 WHERE id=?').run(who.session)], ['signed out', (who) => db.prepare('UPDATE sessions SET expires_at=1 WHERE id=?').run(who.session), (who) => db.prepare('UPDATE sessions SET expires_at=? WHERE id=?').run(Date.now() + 3600_000, who.session)]]) {
        const who = person('Synthetic Out');
        const { id, page } = await setup(who);
        await page.exposeFunction('loseSession', () => lose(who));
        await net(page, async (send, op, w) => { if (op !== 'upload') return send(); await send(); await w.loseSession(); throw new TypeError('lost'); });
        await pick(page);
        await until(async () => /look under Photos/.test(await said(page)), 15_000);
        const note = await said(page);
        await caretIn(page, 0);
        await page.keyboard.type(' LATER');
        // Signed out ends the session for good in the middleware, so a new one stands in for signing in again.
        back(who);
        await page.context().addCookies([{ name: '__Host-imc_session', value: who.token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
        if (!db.prepare('SELECT 1 FROM sessions WHERE id=?').get(who.session)) db.prepare('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)').run(who.session, who.id, Date.now(), Date.now(), Date.now() + 3600_000);
        await press(page);
        await sleep(1800);
        check(`${name} when asked: it stays unknown, and is found after signing in again`, /isn’t known/.test(note) && count(id) === 2 && row(id).story_blocks.includes('LATER') && await page.locator('[data-photo-item]').count() === 2 && await page.locator('#conflict').isHidden(), [note, await status(page), count(id)]);
        await page.context().close();
      }
      // The new card cannot be fetched.
      {
        const { id, page } = await setup();
        let block = true;
        await page.route(/\/admin\/drafts\/\d+$/, (route) => (block && route.request().resourceType() !== 'document' ? route.abort() : route.continue()));
        await pick(page);
        await until(async () => /card under Photos could not be loaded/.test(await said(page)) || /added to the story/.test(await said(page)));
        await sleep(600);
        const cards = await page.locator('[data-photo-item]').count();
        block = false;
        await caretIn(page, 0);
        await page.keyboard.type(' again');
        await press(page);
        await until(async () => await page.locator('[data-photo-item]').count() === 2);
        check('a card that could not be fetched is fetched at the next save; the photo is in the draft meanwhile', cards === 1 && count(id) === 2 && await page.locator('[data-photo-item]').count() === 2 && (await blocks(page)).filter((b) => b.type === 'image').length === 2, [cards, await page.locator('[data-photo-item]').count()]);
        await page.context().close();
      }
      // The page the card comes from never answers: the words are saved all the same.
      {
        const { id, page } = await setup();
        let let_go; const held = new Promise((resolve) => { let_go = resolve; });
        await page.route(/\/admin\/drafts\/\d+$/, async (route) => { if (route.request().resourceType() !== 'document') await held; await route.continue().catch(() => {}); });
        await pick(page);
        await until(() => count(id) === 2);
        await caretIn(page, 0);
        await page.keyboard.type(' HELD');
        await press(page);
        const stored = await until(() => row(id).story_blocks.includes('HELD'), 6000);
        check('a card that never comes holds up no save', stored && await until(async () => /Last saved/.test(await status(page)), 3000), [stored, await status(page)]);
        const gaveUp = await until(async () => /card under Photos could not be loaded/.test(await said(page)), 16_000);
        check('it is given up on, and says so', gaveUp, await said(page));
        let_go();
        await page.unroute(/\/admin\/drafts\/\d+$/);
        await caretIn(page, 0);
        await page.keyboard.type(' on');
        await press(page);
        check('and comes with the next save', await until(async () => await page.locator('[data-photo-item]').count() === 2), await page.locator('[data-photo-item]').count());
        await page.context().close();
      }
      // Two uploads while the page with the first card is slow: one card each, and what is typed on the last is stored.
      for (const start of [0, 1]) {
        const { id, page } = await setup();
        if (!start) {
          db.prepare('DELETE FROM draft_photos WHERE draft_id=?').run(id);
          db.prepare('UPDATE drafts SET story_blocks=? WHERE id=?').run(JSON.stringify([{ id: 'a', type: 'text', text: 'Words' }]), id);
          await canvas(page, id);
          await sleep(900);
          await page.locator('.cv-bar [data-command=photos]').click();
        }
        let let_go; const held = new Promise((resolve) => { let_go = resolve; });
        await page.route(/\/admin\/drafts\/\d+$/, async (route) => { if (route.request().resourceType() !== 'document') await held; await route.continue().catch(() => {}); });
        for (const n of [1, 2]) {
          const file = path.join(pickDir, `quick-${start}-${n}.png`);
          fs.writeFileSync(file, png(900, 600, 90 + n + start * 10));
          await page.locator('[data-canvas-tray] input[type=file]').setInputFiles([file]);
          await until(async () => count(id) === start + n && /added to the story/.test(await said(page)));
        }
        await sleep(600);
        let_go();
        const ids = db.prepare('SELECT id FROM draft_photos WHERE draft_id=? ORDER BY position').all(id).map((p) => String(p.id));
        const cards = () => page.locator('li[data-photo-item]').evaluateAll((all) => all.map((li) => li.dataset.photoItem));
        await until(async () => (await cards()).length >= ids.length);
        await sleep(500);
        const shown = await cards();
        const downs = await page.locator('li[data-photo-item] button[value^="down:"]').evaluateAll((all) => all.map((b) => b.disabled));
        await page.locator(`input[name="photo_${ids.at(-1)}_caption"]`).last().evaluate((el) => { el.value = 'Typed on the last card'; el.dispatchEvent(new Event('input', { bubbles: true })); });
        await press(page);
        const stored = await until(() => db.prepare('SELECT caption FROM draft_photos WHERE id=?').get(ids.at(-1)).caption === 'Typed on the last card', 4000);
        check(`two quick uploads with ${start} photo(s) before: one card each, in order, and the last one’s caption is stored`, ids.length === start + 2 && shown.join() === ids.join() && downs.every((off, i) => off === (i === ids.length - 1)) && stored, { ids, shown, downs, stored });
        await page.context().close();
      }
      fs.rmSync(pickDir, { recursive: true, force: true });
    },

    async walk() {
      // Inside a column: only the paragraph moves, and everything outside the column stays.
      for (const how of ['the arrows', 'dragging']) {
        const made = await story(1, (ids) => [{ id: 'a', type: 'text', text: 'Before the columns.' }, { id: 's', type: 'section', content: [[{ id: 'l', type: 'text', text: 'Left one.\n\nLeft two.\n\nLeft three.' }], [{ id: 'r', type: 'text', text: 'Right words.' }]] }, { id: 'p', type: 'image', photoId: ids[0], alt: 'One' }, { id: 'z', type: 'text', text: 'After the columns.' }]);
        const page = await open(editor, { viewport: { width: 1280, height: 1500 } });
        await canvas(page, made.id);
        await sleep(900);
        const before = await blocks(page);
        if (how === 'the arrows') {
          await caretIn(page, 1);
          // The page takes the caret in on its next frame; a key pressed before that would act on the old one.
          await until(() => F(page).locator('[data-current]').innerText().then((t) => t.startsWith('Left one.')));
          await page.locator('.cv-bar [data-command=drag]').focus();
          await page.keyboard.press('ArrowDown');
        } else {
          const words = (t) => F(page).locator('#article-body p[data-unit]').filter({ hasText: t });
          await words('Left one.').hover();
          await sleep(150);
          const g = await F(page).locator('.cv-gutter .cv-grip').first().boundingBox();
          await lift(page, { x: g.x + 22, y: g.y + 22 });
          const t = await words('Left three.').boundingBox();
          await go(page, { x: t.x + 30, y: t.y + 3 });
          await drop(page);
        }
        await sleep(300);
        const want = structuredClone(before);
        want[1].content[0][0].text = 'Left two.\n\nLeft one.\n\nLeft three.';
        check(`a paragraph moved inside a column by ${how}: the rest of the story is untouched`, JSON.stringify(await blocks(page)) === JSON.stringify(want), await blocks(page));
        await page.context().close();
      }
      // A paragraph carried through a long paragraph module leaves it in one piece behind it.
      const many = (n) => Array.from({ length: n }, (_, i) => `b${i}`).join('\n\n');
      const paragraphs = (list) => list.map((b) => (b.type === 'text' ? b.text.split('\n\n').join('+') : b.type)).join(' | ');
      for (const size of [6, 70]) {
        const made = await story(1, () => [{ id: 'a', type: 'text', text: 'Mover' }, { id: 'b', type: 'text', text: many(size) }]);
        const page = await open(editor, { viewport: { width: 1280, height: 1500 } });
        await canvas(page, made.id);
        await sleep(900);
        const before = JSON.stringify(await blocks(page));
        await caretIn(page, 0);
        await page.locator('.cv-bar [data-command=drag]').focus();
        for (let i = 0; i < size; i++) { await page.keyboard.press('ArrowDown'); await sleep(25); }
        await sleep(300);
        const list = await blocks(page);
        check(`walked by the arrows to the end of a module of ${size} paragraphs: two parts, as it began but for the order`, list.length === 2 && list[0].id === 'b' && list[0].text === many(size) && list[1].text === 'Mover', paragraphs(list).slice(0, 300));
        for (let i = 0; i < size; i++) { await page.keyboard.press('ArrowUp'); await sleep(25); }
        await sleep(300);
        check(`and back up: exactly as it began (${size})`, paragraphs(await blocks(page)) === paragraphs(JSON.parse(before)), paragraphs(await blocks(page)).slice(0, 300));
        // The history holds 50 steps: a longer walk is taken back that far, one paragraph at a time.
        const back = Math.min(size * 2, 50);
        for (let i = 0; i < back; i++) await page.locator('.cv-bar [data-command=undo]').evaluate((b) => b.click());
        await sleep(400);
        const undone = await blocks(page);
        check(`Undo goes back step by step (${size})`, size * 2 <= 50 ? JSON.stringify(undone) === before : paragraphs(undone) === `${many(size).split('\n\n').slice(0, 50).join('+')} | Mover | ${many(size).split('\n\n').slice(50).join('+')}`, paragraphs(undone).slice(0, 400));
        for (let i = 0; i < back; i++) await page.locator('.cv-bar [data-command=redo]').evaluate((b) => b.click());
        await sleep(400);
        // By dragging, down through the module in several drops.
        const inside = await frameOf(page);
        for (const at of [2, 4, size - 1]) {
          const grab = F(page).locator('#article-body [data-unit]').filter({ hasText: /^Mover$/ });
          await grab.evaluate((el) => window.parent.scrollTo(0, window.parent.scrollY + window.frameElement.getBoundingClientRect().top + el.getBoundingClientRect().top - 300));
          await grab.hover();
          await sleep(80);
          const g = await F(page).locator('.cv-gutter .cv-grip').first().boundingBox();
          await lift(page, { x: g.x + 22, y: g.y + 22 });
          const target = F(page).locator('#article-body [data-unit]').filter({ hasText: new RegExp(`^b${at}$`) });
          const t = await target.boundingBox();
          await go(page, { x: t.x + 30, y: t.y + t.height - 4 > 1400 ? 1380 : t.y + t.height + 4 });
          if (t.y > 1300) { await sleep(2500); const again = await target.boundingBox(); await go(page, { x: again.x + 30, y: again.y + again.height + 4 }); }
          await drop(page);
        }
        const after = await blocks(page);
        const order = after.flatMap((b) => b.text.split('\n\n'));
        check(`dragged down through it in three drops: still two parts at most on each side of the paragraph (${size})`, after.length <= 3 && order.filter((x) => x !== 'Mover').join() === many(size).split('\n\n').join() && order.indexOf('Mover') > 1, paragraphs(after).slice(0, 300));
        void inside;
        await page.context().close();
      }
      // A paragraph of the module itself, down and back.
      const own = await story(1, () => [{ id: 'b', type: 'text', text: many(6) }]);
      const q = await open(editor, { viewport: { width: 1280, height: 1500 } });
      await canvas(q, own.id);
      await sleep(900);
      await caretIn(q, 0);
      await q.locator('.cv-bar [data-command=drag]').focus();
      for (let i = 0; i < 3; i++) { await q.keyboard.press('ArrowDown'); await sleep(100); }
      check('a paragraph moved within its own module stays in it', paragraphs(await blocks(q)) === 'b1+b2+b3+b0+b4+b5', paragraphs(await blocks(q)));
      await q.context().close();
      // Paragraphs that were never one are never made one.
      const kept = await story(1, (ids) => [{ id: 'm', type: 'text', text: 'own' }, { id: 'h', type: 'heading', level: 2, text: 'H' }, { id: 'b', type: 'text', text: 'b1\n\nb2' }, { id: 'p', type: 'image', photoId: ids[0], alt: 'x' }]);
      const r = await open(editor, { viewport: { width: 1280, height: 1500 } });
      await canvas(r, kept.id);
      await sleep(900);
      await caretIn(r, 0);
      await r.locator('.cv-bar [data-command=drag]').focus();
      for (let i = 0; i < 2; i++) { await r.keyboard.press('ArrowDown'); await sleep(100); }
      check('a module put inside another cuts it', paragraphs(await blocks(r)) === 'heading | b1 | own | b2 | image', paragraphs(await blocks(r)));
      await F(r).locator('.cv-island:has(.story-module-image)').focus();
      for (let i = 0; i < 4; i++) { await r.keyboard.press('Shift+ArrowUp'); await sleep(100); }
      const texts = (await blocks(r)).filter((b) => b.type === 'text').map((b) => b.text);
      check('and moving a photo about never joins it to what it was never part of', texts.join('|') === 'b1|own|b2', [texts, paragraphs(await blocks(r))]);
      await r.context().close();
    },

    async roles() {
      const made = await story(1);
      db.prepare("UPDATE drafts SET created_by=?, source='editor', review_state='submitted' WHERE id=?").run(writer.id, made.id);
      const page = await open(writer, { viewport: { width: 1280, height: 1400 } });
      await canvas(page, made.id);
      await sleep(900);
      await F(page).locator('.story-module-image a').click();
      await sleep(150);
      check('someone who may only read gets no handles, panel or bar', await F(page).locator('.cv-size').isHidden() && await F(page).locator('.cv-gutter').isHidden() && await page.locator('[data-canvas-bar]').isHidden() && await page.locator('[data-canvas-tray]').isHidden());
      const stored = JSON.stringify(await blocks(page));
      const fig = await figure(page), col = await column(page);
      await carry(page, { x: fig.x + fig.width / 2, y: fig.y + 10 }, { x: col.x + col.width * .9, y: fig.y + 300 });
      check('and nothing can be dragged', await page.locator('.cv-ghost').count() === 0);
      await drop(page);
      await F(page).locator('[data-island]').focus().catch(() => {});
      await page.keyboard.press('Shift+ArrowRight');
      check('or moved by the keyboard', JSON.stringify(await blocks(page)) === stored);
      const n = db.prepare('SELECT COUNT(*) n FROM draft_photos WHERE draft_id=?').get(made.id).n;
      await (await frameOf(page)).evaluate(() => { const data = new DataTransfer(); data.items.add(new File(['x'], 'x.png', { type: 'image/png' })); document.getElementById('article-body').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data })); });
      await sleep(300);
      check('a dropped file is refused in plain words', (await note(page)) === 'You can only read this story, so nothing was added.' && db.prepare('SELECT COUNT(*) n FROM draft_photos WHERE draft_id=?').get(made.id).n === n, await note(page));
      await page.context().close();
      // The classic editor is as it was: none of this shows until the new editor is chosen.
      const fresh = await open(editor);
      await fresh.goto(`${BASE}/admin/drafts/${made.id}`);
      check('the classic editor shows none of it', await fresh.locator('#canvas-editor').isHidden() && await fresh.locator('.cv-ghost, .cv-thumb').count() === 0);
      await fresh.context().close();
    },
  };

  for (const [name, run] of Object.entries(parts)) {
    if (only.length && !only.includes(name)) continue;
    console.log(`-- ${name}`);
    try { await run(); } catch (error) { check(`part ${name} ran to the end`, false, String(error.stack || error).slice(0, 1500)); }
  }
  check('no script errors on any page', !pageErrors.length, pageErrors.slice(0, 3));
} finally {
  await browser?.close().catch(() => {});
  db?.close();
  server.kill();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${checks} checks passed, ${failures.length} failed`);
if (failures.length) { console.log(failures.map((f) => `  - ${f}`).join('\n')); console.log(serverLog.join('').split('\n').filter((l) => /error/i.test(l)).slice(0, 10).join('\n')); process.exit(1); }
