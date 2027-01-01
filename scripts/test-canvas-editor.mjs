#!/usr/bin/env node
// The new editor (issue #221) in a real browser against the built server, synthetic data only, throwaway DATA_DIR.
//   npm run build
//   [PLAYWRIGHT_ROOT=<folder>] [CHROMIUM_PATH=<browser>] [CHROMIUM_NO_SANDBOX=1] [AXE_JS=<axe.min.js>] [PORT=n]
//   [ONLY=typing,paste] [SHOTS=<folder>] node scripts/test-canvas-editor.mjs
// Parts: review switch lossless typing paste ime modules redraw markdown compare opening safety roles phone scale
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const playwrightRequire = process.env.PLAYWRIGHT_ROOT ? createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json')) : createRequire(import.meta.url);
const { chromium } = (() => {
  for (const spec of ['playwright', '/opt/node22/lib/node_modules/playwright']) { try { return playwrightRequire(spec); } catch { /* try the next */ } }
  throw new Error('Playwright was not found. Install it or set PLAYWRIGHT_ROOT to a folder whose node_modules has it.');
})();
const PORT = Number(process.env.PORT || 4821);
const BASE = `http://localhost:${PORT}`;
const only = (process.env.ONLY || '').split(',').filter(Boolean);
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
if (shots) fs.mkdirSync(shots, { recursive: true });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-canvas-'));
let checks = 0;
const failures = [];
const check = (label, ok, detail) => {
  if (ok) { checks++; console.log(`PASS ${label}`); } else { failures.push(label); console.log(`FAIL ${label}${detail === undefined ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 6000) => { const end = Date.now() + ms; for (;;) { try { if (await fn()) return true; } catch { /* not yet */ } if (Date.now() > end) return false; await sleep(60); } };

const serverLog = [];
const server = spawn(process.execPath, ['dist/server/entry.mjs'], {
  cwd: ROOT,
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-canvas-auth-' + 'x'.repeat(32),
    RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', PUBLISH_TOKEN: '', AGENT_API_TOKEN: '', TURNSTILE_SECRET_KEY: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', (d) => serverLog.push(String(d)));
server.stderr.on('data', (d) => serverLog.push(String(d)));
process.on('exit', () => server.kill());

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
    await context.route('**/*', (r) => { const u = new URL(r.request().url()); return u.origin === BASE || u.protocol === 'data:' || u.protocol === 'about:' ? r.continue() : r.abort(); });
    const page = await context.newPage();
    page.on('pageerror', (e) => pageErrors.push(String(e.stack || e)));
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

  const PARAS = [{ id: 'one', type: 'text', text: 'Alpha beta gamma.\n\nSecond paragraph.' }];
  const EVERY = (photo, photo2) => [
    { id: 'm1', type: 'text', text: 'Opening words with **bold**, *slanted* and a [link](https://example.org/a).\n\nA soft\nline, a hard\\\nbreak and \\[brackets\\] &lt;here> &amp; there.' },
    { id: 'm2', type: 'heading', level: 2, text: 'A made-up heading with *stars*' },
    { id: 'm3', type: 'quote', text: 'A quoted line.\n\nAnd a second.' },
    { id: 'm4', type: 'list', items: ['First item', 'Second item'] },
    { id: 'm5', type: 'image', photoId: photo, alt: 'A synthetic picture', placement: 'right', width: 40, linesDown: 2 },
    { id: 'm6', type: 'text', text: 'Words that run beside the picture. '.repeat(30).trim() },
    { id: 'm7', type: 'gallery', photos: [{ photoId: photo }, { photoId: photo2 }], columns: 2 },
    { id: 'm8', type: 'section', content: [[{ id: 's1', type: 'text', text: 'Left column words.' }], [{ id: 's2', type: 'heading', level: 3, text: 'Right column' }]] },
    { id: 'm9', type: 'pullquote', text: 'A pulled line.', attribution: 'Synthetic Person' },
    { id: 'm10', type: 'factbox', heading: 'Facts', items: ['One fact'] },
    { id: 'm11', type: 'timeline', heading: 'When', entries: [{ label: '2026', text: 'It happened.' }] },
    { id: 'm12', type: 'qa', items: [{ question: 'Why?', answer: 'Because.' }] },
    { id: 'm13', type: 'button', label: 'Sign up', url: 'https://example.org/go' },
    { id: 'm14', type: 'video', label: 'A video', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
    { id: 'm15', type: 'flyer', photoId: photo2 },
    { id: 'm16', type: 'divider' },
    { id: 'm17', type: 'text', text: 'Not editable here:\n\n## a Markdown heading inside a paragraph' },
  ];
  async function richDraft(extra = {}, only = () => true) {
    const id = await draft({ body: 'x'.repeat(10), dek: 'A synthetic summary.' });
    const photos = await addPhotos(id, 2);
    const res = await post(`/api/admin/drafts/${id}/save`, fd({ version: row(id).updated_at, title: 'Synthetic canvas story', author: 'Synthetic Writer', section: 'news', area: 'conference', date: '2026-12-20', photoLayout: 'one', dek: 'A synthetic summary.', storyBlocks: JSON.stringify(EVERY(photos[0].id, photos[1].id).filter(only)), keyPointsPresent: '1', keyPoint0: 'A first point', ...extra }));
    assert.equal(res.status, 200, await res.clone().text());
    return { id, photos };
  }

  const parts = {
    // The caret is taken in once a frame. A command given before that frame must still act on the part the caret is in.
    async stale() {
      const THREE = [{ id: 'a', type: 'text', text: 'First words.' }, { id: 'b', type: 'text', text: 'Second words.' }, { id: 'c', type: 'text', text: 'Third words.' }];
      const order = async (page) => (await blocks(page)).map((b) => (b.type === 'text' ? b.text.split(' ')[0] : b.type)).join(' ');
      /** The caret was in the first paragraph; it is now put in the second while the page's next frame is held back. */
      async function held(label, act, want, seen = order) {
        const id = await draft({ storyBlocks: THREE });
        const photos = await addPhotos(id, 1);
        const page = await open();
        page.on('dialog', (d) => d.accept());
        try {
          await canvas(page, id);
          await F(page).locator('#article-body').evaluate((host) => {
            const win = host.ownerDocument.defaultView;
            win.requestAnimationFrame = (run) => win.setTimeout(run, 1500);
            win.cancelAnimationFrame = (timer) => win.clearTimeout(timer);
          });
          await caretIn(page, 0);
          await until(async () => (await F(page).locator('[data-current]').innerText()).startsWith('First'));
          await caretIn(page, 1);
          await act(page, photos);
          let got;
          await until(async () => (got = await seen(page)) === want, 3000);
          await sleep(1700); // the held frame has run by now and must not undo it
          got = await seen(page);
          check(`before the next frame, ${label} acts where the caret is now`, got === want, got);
        } catch (error) { check(`before the next frame, ${label} acts where the caret is now`, false, String(error).slice(0, 300)); }
        await page.context().close();
      }
      const press = (command) => (page) => page.locator(`.cv-bar [data-command=${command}]`).click();
      await held('“Move down”', press('down'), 'First Third Second');
      await held('“Move up”', press('up'), 'Second First Third');
      await held('the down arrow on “Drag”', async (page) => { await page.locator('.cv-bar [data-command=drag]').focus(); await page.keyboard.press('ArrowDown'); }, 'First Third Second');
      await held('Alt+Shift+Down', (page) => page.keyboard.press('Alt+Shift+ArrowDown'), 'First Third Second');
      await held('“Remove”', press('remove'), 'First Third');
      await held('“+ Add”', async (page) => { await press('add')(page); await page.getByRole('menuitem', { name: 'Divider' }).click(); }, 'First Second divider Third');
      await held('a photo pressed in the panel', (page) => page.locator('[data-tray-photos] button').first().click(), 'First Second image Third');
      await held('“Layouts and parts”', async (page) => { await page.locator('[data-more="modules"]').click(); await page.locator('button[data-library-item][data-add-module="heading"]').click(); }, 'First Second heading Third');
      await held('“Settings”', press('settings'), 'Second words.', (page) => page.locator('#module-fields textarea').first().inputValue().catch(() => ''));
    },

    // The review of the first version: each check here fails without its fix.
    async review() {
      const page = await open();
      let answer = null;
      page.on('dialog', (d) => d.accept(d.type() === 'prompt' && answer ? answer.shift() : undefined));
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      const prose = F(page).locator('#article-body');
      const seen = () => prose.innerText();
      page.setDefaultTimeout(8000);
      const locked = () => F(page).locator('[data-edit-as-text]').count();

      // B1: an address typed one character at a time.
      try {
        const addresses = [' https://example.org/my_form.pdf before Friday, and bring a friend.', ' www.my_site.org is it', ' see http://a.org/x~y*z[1] (and more)', ' https://example.org/a_(b), ok'];
        for (const typed of addresses) {
          await canvas(page, await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'Start' }] }));
          await caretIn(page, 0);
          let broke = '';
          for (const [i, c] of [...typed].entries()) {
            await page.keyboard.type(c);
            const want = 'Start' + typed.slice(0, i + 1);
            const got = (await seen()).replace(/\u00a0/g, ' ');
            if (got.trimEnd() !== want.trimEnd() || await locked()) { broke = `after ${JSON.stringify(want)}: ${JSON.stringify(got)}`; break; }
          }
          check(`typing ${JSON.stringify(typed.trim())} key by key never locks or drops anything`, !broke, broke);
          for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace');
          await page.keyboard.type('!');
          check('and it can be taken back and written on', (await seen()).replace(/\u00a0/g, ' ').trimEnd() === ('Start' + typed).slice(0, -6).trimEnd() + '!' || (await seen()).replace(/\u00a0/g, ' ').endsWith('!'), await seen());
        }
      } catch (error) { check(`B1 ran to the end`, false, error.message.slice(0, 200)); await page.unroute('**/canvas').catch(() => {}); }

      // An address followed directly by “<”, and “&amp;” typed inside one: readers see what was seen on the canvas (#222).
      try {
        for (const typed of [' https://example.org/a<b and on', ' www.example.org/x<y', ' (https://example.org/a<b)', ' https://example.org/q?a=1&amp;b=2 end', ' https://example.org/a&amp;', ' https://example.org/a&lt;']) {
          const id = await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'Start' }] });
          await canvas(page, id);
          await caretIn(page, 0);
          await page.keyboard.type(typed);
          const shown = (await seen()).replace(/\u00a0/g, ' ').trim();
          await save(page);
          await canvas(page, id);
          const again = (await seen()).replace(/\u00a0/g, ' ').trim();
          assert.equal((await post(`/api/admin/drafts/${id}/publish`, fd({ version: row(id).updated_at }))).status, 303);
          const reader = await open();
          await reader.goto(`${BASE}/stories/${row(id).slug}/`);
          const read = (await reader.locator('#article-body').innerText()).trim();
          check(`typing ${JSON.stringify(typed.trim())}: canvas, reopened canvas and the story page read the same`, shown === ('Start' + typed).trim() && again === shown && read === shown, { shown, again, read });
          await reader.context().close();
        }
      } catch (error) { check(`the address check ran to the end`, false, error.message.slice(0, 200)); }

      // M1: cut and paste across paragraphs keeps what the words are.
      try {
        const rich = [{ id: 'a', type: 'text', text: 'Intro line.\n\nSee the [agenda](https://example.org/agenda) and **bring** soup.' }, { id: 'h', type: 'heading', level: 2, text: 'What to bring' }, { id: 'l', type: 'list', items: ['Soup', 'Chairs'] }, { id: 'd', type: 'divider' }, { id: 'e', type: 'text', text: 'Ending.' }];
        await canvas(page, await draft({ storyBlocks: rich }));
        await prose.evaluate((h) => { const u = h.querySelectorAll('[data-unit]'), d = h.ownerDocument; h.focus(); d.getSelection().setBaseAndExtent(u[1], 0, u[5], u[5].childNodes.length); });
        await page.keyboard.press('Control+x');
        check('cut says that the divider was removed and not copied', /1 divider/i.test(await note(page)), await note(page));
        await caretIn(page, await F(page).locator('#article-body [data-unit]').count() - 1);
        await page.keyboard.press('Enter');
        await page.keyboard.press('Control+v');
        await until(async () => (await blocks(page)).length > 2);
        const pasted = JSON.stringify(await blocks(page));
        check('cut and paste keeps the link, the bold, the heading and the list', pasted.includes('[agenda](https://example.org/agenda)') && pasted.includes('**bring**') && (await blocks(page)).some((b) => b.type === 'heading' && b.text === 'What to bring') && (await blocks(page)).some((b) => b.type === 'list' && b.items.join() === 'Soup,Chairs'), pasted);
      } catch (error) { check(`M1 ran to the end`, false, error.message.slice(0, 200)); await page.unroute('**/canvas').catch(() => {}); }

      // M2: a heading too long to be one, and formats a heading or list can't keep.
      try {
        await canvas(page, await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'One.' }] }));
        await caretIn(page, 0);
        await page.keyboard.press('Enter');
        await paste(page, `<h1>${'A long pasted headline '.repeat(20)}LASTWORD</h1><ul><li>See <a href="https://example.org/a">the form</a></li></ul>`, 'x');
        const long = await blocks(page);
        check('a pasted heading over 300 characters becomes a paragraph and keeps every word', !long.some((b) => b.type === 'heading') && JSON.stringify(long).includes('LASTWORD'), long);
        check('it is said, and so are the links a list cannot hold', /longer than 300/.test(await note(page)) && /links could not be kept/.test(await note(page)), await note(page));
      } catch (error) { check(`M2 ran to the end`, false, error.message.slice(0, 200)); await page.unroute('**/canvas').catch(() => {}); }

      // M3: the first drawing does not move a caret that is in use.
      try {
        // Opened by the button (which puts the caret at the start once the page is drawn), with a slow drawing.
        const slow = await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'Alpha.' }] });
        await page.goto(`${BASE}/admin/drafts/${slow}`);
        await page.evaluate(() => localStorage.removeItem('imc.storyEditor.view.v1'));
        await page.reload();
        await page.route('**/canvas', async (r) => { await sleep(1500); await r.continue().catch(() => {}); });
        await page.locator('[data-canvas-toggle]').click();
        await F(page).locator('[data-unit]').first().waitFor();
        await caretIn(page, 0);
        await page.keyboard.type(' typed at once', { delay: 150 });
        await sleep(500);
        check('typing before the first drawing arrives stays where it was', (await texts(page))[0] === 'Alpha. typed at once', await texts(page));
        await page.unroute('**/canvas');
      } catch (error) { check(`M3 ran to the end`, false, error.message.slice(0, 200)); await page.unroute('**/canvas').catch(() => {}); }

      // M4: a tool that changes another paragraph, and a keyboard that half joins two.
      try {
        await canvas(page, await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'Teh first.' }, { id: 'b', type: 'text', text: 'Second here.' }] }));
        await caretIn(page, 1);
        await prose.evaluate((host) => { host.querySelector('[data-module-id=a] p').firstChild.nodeValue = 'The first.'; host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' })); });
        check('a change made elsewhere by a tool is taken', (await texts(page))[0] === 'The first.', await texts(page));
        await page.keyboard.press('Control+z');
        check('in one undo step', (await texts(page))[0] === 'Teh first.' && (await seen()).includes('Teh first.'), await texts(page));
        await canvas(page, await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'First one.' }, { id: 'b', type: 'text', text: 'Second A.\n\nSecond B.' }] }));
        await caretIn(page, 1, 'start');
        await prose.evaluate((host) => { const d = host.ownerDocument, [a, b] = host.querySelectorAll('[data-module-id]'); const p = b.querySelector('p'), at = a.querySelector('p').firstChild, len = at.length; at.appendData(p.textContent); p.remove(); d.getSelection().collapse(at, len); host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' })); });
        check('a part that lost a paragraph is redrawn from the list: nothing twice, nothing missing', JSON.stringify(await texts(page)) === JSON.stringify(['First one.', 'Second A.\n\nSecond B.']) && (await seen()).match(/Second A/g).length === 1 && !(await seen()).includes('First one.Second'), [await texts(page), await seen()]);
      } catch (error) { check(`M4 ran to the end`, false, error.message.slice(0, 200)); await page.unroute('**/canvas').catch(() => {}); }

      // L1, L3, L4: select all, emptied columns, typing on a part without words.
      try {
        const sectioned = () => draft({ storyBlocks: [{ id: 'd', type: 'divider' }, { id: 'a', type: 'text', text: 'One.' }, { id: 's', type: 'section', content: [[{ id: 's1', type: 'text', text: 'Left.' }], [{ id: 's2', type: 'text', text: 'Right.' }]] }] });
        await canvas(page, await sectioned());
        await caretIn(page, 0);
        await page.keyboard.press('Control+a');
        await page.keyboard.type('New');
        const all = await blocks(page);
        check('select all from a story that starts with a divider takes everything, and leaves no empty two-column part', JSON.stringify(await texts(page)) === '["New"]' && !all.some((b) => b.type === 'section' || b.type === 'divider'), all);
        await canvas(page, await sectioned());
        await caretIn(page, 1);
        await page.locator('.cv-bar [data-command=remove]').click();
        await F(page).locator('.story-section-column').first().locator('[data-unit]').click();
        await page.keyboard.type('Typed where it was emptied.');
        check('an emptied column can be typed into', (await blocks(page)).find((b) => b.type === 'section')?.content[0][0]?.text === 'Typed where it was emptied.', await blocks(page));
      } catch (error) { check(`L3 ran to the end`, false, error.message.slice(0, 200)); }
      // L4: typing on a part without words.
      try {
        await canvas(page, await draft({ storyBlocks: [{ id: 'd', type: 'divider' }, { id: 'a', type: 'text', text: 'One.' }] }));
        await F(page).locator('[data-island]').first().focus();
        await page.keyboard.type('x');
        check('typing on a part without words says what to do', /no text to type into/.test(await note(page)), await note(page));
      } catch (error) { check(`L1, L3, L4 ran to the end`, false, error.message.slice(0, 200)); await page.unroute('**/canvas').catch(() => {}); }

      // L2: two breaks make a paragraph.
      try {
        await canvas(page, await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'One.' }] }));
        await caretIn(page, 0);
        await page.keyboard.press('Shift+Enter');
        await page.keyboard.press('Shift+Enter');
        await page.keyboard.type('Two.');
        check('two line breaks make a new paragraph, typed', (await texts(page))[0] === 'One.\n\nTwo.' && await F(page).locator('#article-body p[data-unit]').count() === 2, await texts(page));
        await page.keyboard.press('Enter');
        await paste(page, '<div>First.<br><br>Second.</div>', 'x');
        check('and pasted', (await texts(page))[0] === 'One.\n\nTwo.\n\nFirst.\n\nSecond.', await texts(page));
      } catch (error) { check(`L2 ran to the end`, false, error.message.slice(0, 200)); await page.unroute('**/canvas').catch(() => {}); }

      // A break typed just before a character stored in its escaped form.
      try {
        await canvas(page, await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'stars\\*' }] }));
        await caretIn(page, 0);
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('Shift+Enter');
        check('a line break typed beside an escaped character is stored', /^stars(\\| {2})\n\\\*$/.test((await texts(page))[0]), await texts(page));
      } catch (error) { check(`a break beside an escaped character ran to the end`, false, error.message.slice(0, 200)); }

      // Typing goes on after the page is drawn again around the caret.
      try {
        await canvas(page, await draft({ storyBlocks: [{ id: 'd', type: 'divider' }, { id: 'a', type: 'text', text: 'Last words.' }, { id: 'b', type: 'text', text: '' }] }));
        await caretIn(page, 1);
        await page.keyboard.press('Backspace');
        await sleep(1200);
        await page.keyboard.type(' Still here.');
        check('the redraw after a part goes does not lose the caret or the next keys', (await texts(page))[1] === 'Last words. Still here.', await texts(page));
      } catch (error) { check(`the redraw check ran to the end`, false, error.message.slice(0, 200)); }

      // Typing on after "/" is writing, not choosing.
      try {
        await canvas(page, await draft({ storyBlocks: [{ id: 'a', type: 'text', text: '' }] }));
        await caretIn(page, 0);
        await page.keyboard.type('//server and words');
        check('typing on after “/” keeps every key and closes the menu', (await texts(page))[0] === '//server and words' && await page.locator('[data-canvas-menu]').isHidden(), await texts(page));
      } catch (error) { check(`the slash check ran to the end`, false, error.message.slice(0, 200)); }

      // Select all in a story that starts with a part without words: formats and Delete work on it.
      try {
        const story = [{ id: 'd', type: 'divider' }, { id: 'a', type: 'text', text: 'Alpha.' }, { id: 'z', type: 'divider' }];
        await canvas(page, await draft({ storyBlocks: story }));
        await caretIn(page, 0);
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Control+b');
        check('bold works on a selection that starts and ends on dividers', (await texts(page))[1] === '**Alpha.**', await texts(page));
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Delete');
        check('and Delete takes it all', JSON.stringify(await texts(page)) === '[""]', await texts(page));
      } catch (error) { check(`the divider selection ran to the end`, false, error.message.slice(0, 200)); }

      // N2: text a browser tool puts in is saved, or the page is put back and that is said. Never left on screen unsaved.
      for (const [name, start, command, html, wanted] of [
        ['two paragraphs of HTML into a paragraph', { type: 'text', text: 'One' }, 'insertHTML', '<p>alpha</p><p>beta</p>', ['alpha', 'beta']],
        ['two paragraphs of text into a list', { type: 'list', items: ['One', 'two'] }, 'insertText', ' alpha\n\nbeta', ['alpha', 'beta']],
        ['select all, then insert', { type: 'text', text: 'One' }, 'selectAll', 'Only this', ['Only this']],
        ['a plain paragraph added inside a part', { type: 'text', text: 'One' }, 'append', 'Inserted paragraph.', ['Inserted paragraph.']],
        ['a plain paragraph added between parts', { type: 'text', text: 'One' }, 'between', 'Between the parts.', ['Between the parts.']],
      ]) {
        try {
          await canvas(page, await draft({ storyBlocks: [{ id: 'a', ...start }, { id: 'z', type: 'text', text: 'Last.' }] }));
          await caretIn(page, 0);
          await prose.evaluate((h, [command, html]) => {
            const d = h.ownerDocument;
            if (command === 'selectAll') { d.execCommand('selectAll'); d.execCommand('insertText', false, html); return; }
            if (command !== 'append' && command !== 'between') { d.execCommand(command, false, html); return; }
            const p = d.createElement('p'); p.textContent = html;
            if (command === 'append') h.querySelector('[data-module-id=a]').append(p); else h.insertBefore(p, h.lastElementChild);
            h.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
          }, [command, html]);
          await sleep(200);
          const shown = await seen(), stored = JSON.stringify(await blocks(page)), said = await note(page), live = await page.locator('[data-canvas-live]').textContent();
          const kept = wanted.every((w) => shown.includes(w) && stored.includes(w));
          const refused = wanted.every((w) => !shown.includes(w) && !stored.includes(w)) && /browser tool/.test(said);
          check(`${name}: saved, or put back and said`, (kept || refused) && /browser tool/.test(said) && said === live, { shown, stored, said });
        } catch (error) { check(`${name} ran to the end`, false, error.message.slice(0, 200)); }
      }

      // N10: a change that came with no typing event is taken in, and Save saves it.
      try {
        const id = await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'Teh one.' }] });
        await canvas(page, id);
        await prose.evaluate((h) => { h.querySelector('p').firstChild.nodeValue = 'The one.'; });
        await save(page);
        await until(() => JSON.parse(row(id).story_blocks)[0].text === 'The one.', 3000);
        check('a silent change on the page is saved', JSON.parse(row(id).story_blocks)[0].text === 'The one.' && (await texts(page))[0] === 'The one.', row(id).story_blocks);
      } catch (error) { check(`the silent change ran to the end`, false, error.message.slice(0, 200)); }

      // N3: a part the canvas can't edit is cut with its words on the clipboard.
      try {
        await canvas(page, await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'One.' }, { id: 't', type: 'text', text: '## Head\n\nImportant words here.' }, { id: 'f', type: 'factbox', heading: 'Facts box', items: ['A fact'] }, { id: 'b', type: 'text', text: 'Two.' }] }));
        await caretIn(page, 0);
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Control+x');
        const clip = await page.evaluate(() => navigator.clipboard.readText());
        check('cut takes the words of parts it can’t edit, and says so truly', ['One.', 'Important words here.', 'Facts box', 'A fact', 'Two.'].every((w) => clip.includes(w)) && /copied as plain words only/.test(await note(page)) && !/not copied/.test(await note(page)), [clip, await note(page)]);
      } catch (error) { check(`the cut check ran to the end`, false, error.message.slice(0, 200)); }

      // N4: undo goes back word by word.
      try {
        await canvas(page, await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'Start.' }] }));
        await caretIn(page, 0);
        await page.keyboard.type(' one two three', { delay: 30 });
        await page.keyboard.press('Control+z');
        check('one undo takes back one word', (await texts(page))[0] === 'Start. one two', await texts(page));
      } catch (error) { check(`the undo check ran to the end`, false, error.message.slice(0, 200)); }

      // N7: the heading limit in plain words.
      try {
        await canvas(page, await draft({ storyBlocks: [{ id: 'h', type: 'heading', level: 2, text: 'Head' }] }));
        await caretIn(page, 0);
        await paste(page, '', ' long'.repeat(80));
        check('a heading over 300 characters is refused in plain words', (await note(page)).startsWith('A heading can have at most 300 characters'), await note(page));
      } catch (error) { check(`the heading check ran to the end`, false, error.message.slice(0, 200)); }

      // N6: “Copy my text” has the addresses of buttons and videos.
      try {
        const id = await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'One.' }, { id: 'b', type: 'button', label: 'Sign up', url: 'https://example.org/go' }, { id: 'v', type: 'video', label: 'A video', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }] });
        await canvas(page, id);
        db.prepare('UPDATE drafts SET updated_at=updated_at+1 WHERE id=?').run(id);
        await caretIn(page, 0);
        await page.keyboard.type('!');
        await page.locator('#save-btn').click();
        await page.locator('[data-copy-unsaved]').click();
        await sleep(300);
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        check('“Copy my text” includes button and video addresses', copied.includes('https://example.org/go') && copied.includes('dQw4w9WgXcQ'), copied);
      } catch (error) { check(`the copy check ran to the end`, false, error.message.slice(0, 200)); }

      // N5: a failed download of the new editor's code is said, without a tool bar, and cleared by a later success.
      try {
        const id = await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'Words.' }] });
        const poor = await open();
        await poor.route('**/_astro/app.*.js', (r) => r.abort());
        await poor.goto(`${BASE}/admin/drafts/${id}`);
        await poor.evaluate(() => localStorage.removeItem('imc.storyEditor.view.v1'));
        await poor.reload();
        await poor.locator('[data-canvas-toggle]').click();
        await until(() => poor.locator('[data-canvas-note]').isVisible());
        const hid = await poor.locator('.cv-bar').isHidden();
        await poor.unroute('**/_astro/app.*.js');
        await poor.locator('[data-canvas-toggle]').click();
        await poor.locator('[data-canvas-toggle]').click();
        await ready(poor);
        check('a failed load hides the tool bar, and a later one clears the message', hid && await poor.locator('.cv-bar').isVisible() && await poor.locator('[data-canvas-note]').isHidden(), [hid, await poor.locator('[data-canvas-note]').textContent()]);
        await poor.context().close();
      } catch (error) { check(`the failed download ran to the end`, false, error.message.slice(0, 200)); }

      // A selection from inside a line to the start of the next takes the line break with it.
      try {
        const got = [];
        for (const key of ['Delete', 'X']) {
          await canvas(page, await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'Alpha one.\n\nBeta two.' }] }));
          await caretIn(page, 0);
          await page.keyboard.press('ArrowLeft');
          await page.keyboard.press('Shift+ArrowRight');
          await page.keyboard.press('Shift+ArrowRight');
          if (key === 'X') await page.keyboard.type('X'); else await page.keyboard.press(key);
          got.push((await texts(page))[0]);
        }
        check('deleting or typing over the end of a line joins the lines', JSON.stringify(got) === JSON.stringify(['Alpha oneBeta two.', 'Alpha oneXBeta two.']), got);
      } catch (error) { check(`the line-end check ran to the end`, false, error.message.slice(0, 200)); }

      // R1 and R2: wherever a tool puts words, what the page shows and what is saved match, or the person is told.
      const toolStory = () => [{ id: 'a', type: 'text', text: 'One.' }, { id: 'p', type: 'image', photoId: toolPhoto, alt: 'A synthetic picture' }, { id: 'd', type: 'divider' },
        { id: 's', type: 'section', content: [[{ id: 's1', type: 'text', text: 'L.' }], [{ id: 's2', type: 'text', text: 'R.' }]] }, { id: 'z', type: 'text', text: 'Last.' }];
      let toolPhoto = 0;
      for (const [name, silent, outcome, act] of [
        ['a word a tool had wrapped, when a paragraph goes into its line', false, 'taken', (h) => { h.querySelector('p').innerHTML = 'One. <g-mark>KEEPME</g-mark> beside<div>MORE</div>'; }],
        ['text in a custom element of its own', false, 'taken', (h) => { const g = h.ownerDocument.createElement('x-note'); g.textContent = 'KEEPME MORE'; h.querySelector('[data-module-id=a]').append(g); }],
        ['text between the columns', false, 'taken', (h) => { const g = h.ownerDocument.createElement('div'); g.textContent = 'KEEPME MORE'; h.querySelector('.story-section').append(g); }],
        ['text inside a divider', false, 'refused', (h) => { h.querySelector('[data-module-id=d]').append('KEEPME MORE'); }],
        ['text inside a photo', false, 'refused', (h) => { h.querySelector('[data-module-id=p]').append('KEEPME MORE'); }],
        ['text in a column with no typing event', true, 'taken', (h) => { const g = h.ownerDocument.createElement('div'); g.textContent = 'KEEPME MORE'; h.querySelectorAll('.story-section-column')[1].append(g); }],
        ['a copy of a part with no typing event', true, 'taken', (h) => { const c = h.querySelector('[data-module-id=z]').cloneNode(true); c.querySelector('p').textContent = 'KEEPME MORE'; h.append(c); }],
        ['text inside a divider with no typing event', true, 'refused', (h) => { h.querySelector('[data-module-id=d]').append('KEEPME MORE'); }],
      ]) {
        try {
          const id = await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'One.' }] });
          toolPhoto = (await addPhotos(id, 1))[0].id;
          const saved = await post(`/api/admin/drafts/${id}/save`, fd({ version: row(id).updated_at, title: 'Synthetic canvas story', author: 'Synthetic Writer', section: 'news', area: 'conference', date: '2026-12-20', photoLayout: 'one', storyBlocks: JSON.stringify(toolStory()) }));
          assert.equal(saved.status, 200);
          await canvas(page, id);
          await sleep(500);
          await caretIn(page, 0);
          await prose.evaluate((h, [code, silent]) => { (0, h.ownerDocument.defaultView.parent.eval)(`(${code})`)(h); if (!silent) h.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' })); }, [act.toString(), silent]);
          await sleep(250);
          await save(page);
          await sleep(250);
          const shown = await seen(), stored = row(id).story_blocks, said = await note(page), live = await page.locator('[data-canvas-live]').textContent();
          const taken = ['KEEPME', 'MORE'].every((w) => shown.includes(w) && stored.includes(w));
          const refused = !/KEEPME|MORE/.test(shown + stored);
          check(`${name}: ${outcome === 'taken' ? 'saved' : 'put back'}, and said`, (outcome === 'taken' ? taken : refused) && /browser tool/.test(said) && said === live && ['One.', 'L.', 'R.', 'Last.'].every((w) => shown.includes(w) && stored.includes(w)), { shown, stored, said });
        } catch (error) { check(`${name} ran to the end`, false, error.message.slice(0, 200)); }
      }

      // A tool that puts the same loose text back again and again (#222): twice is taken, then it is left out and said.
      for (const [name, inside] of [['between the parts', false], ['inside a part', true]]) {
        try {
          const id = await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'One.' }] });
          await canvas(page, id);
          await caretIn(page, 0);
          const write = () => prose.evaluate((h, inside) => {
            if (inside) h.querySelector('[data-module-id=a]').append('REPEATED words');
            else { const d = h.ownerDocument.createElement('div'); d.textContent = 'REPEATED words'; h.append(d); }
          }, inside);
          const count = async () => (await blocks(page)).map((b) => b.text).join('\n').split('REPEATED').length - 1;
          for (let i = 0; i < 8; i++) { await write(); await sleep(150); }
          await sleep(200);
          const taken = await count();
          check(`the same loose text ${name}, over and over: taken twice, then left out`, taken === 2 && (await seen()).split('REPEATED').length - 1 === 2, [taken, await seen()]);
          check(`and it is said (${name})`, /keeps adding the same text/.test(await note(page)), await note(page));
          await sleep(2200);
          await write();
          await sleep(300);
          check(`after a quiet moment the text is taken again (${name})`, await count() === 3, await count());
        } catch (error) { check(`the repeating tool check (${name}) ran to the end`, false, error.message.slice(0, 200)); }
      }

      // A grammar tool's own overlays are not words.
      try {
        const id = await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'One.' }] });
        await canvas(page, id);
        await caretIn(page, 0);
        await prose.evaluate((h) => {
          const d = h.ownerDocument;
          const own = d.createElement('grammar-extension');
          own.attachShadow({ mode: 'open' }).textContent = 'SUGGESTION';
          const mark = d.createElement('lt-highlighter');
          mark.setAttribute('contenteditable', 'false');
          mark.textContent = 'SUGGESTION';
          h.append(own);
          h.querySelector('[data-module-id=a]').append(mark, d.createElement('x-empty'));
          h.dispatchEvent(new InputEvent('input', { bubbles: true }));
        });
        await page.keyboard.type(' Two.');
        await save(page);
        check('a grammar tool’s overlays stay out of the story, without a message', JSON.parse(row(id).story_blocks).length === 1 && JSON.parse(row(id).story_blocks)[0].text === 'One. Two.' && !/browser tool/.test(await page.locator('[data-canvas-note]').textContent()), row(id).story_blocks);
      } catch (error) { check(`the overlay check ran to the end`, false, error.message.slice(0, 200)); }

      // L5: undo does not bring back an older headline typed over in the classic editor.
      try {
        await canvas(page, await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'Words.' }] }));
        await F(page).locator('[data-title]').click();
        await page.keyboard.press('End');
        await page.keyboard.type(' AB');
        await page.locator('[data-canvas-toggle]').click();
        await page.locator('#f-title').fill('A wholly new headline typed in classic');
        await page.locator('#blocks-undo').click({ force: true });
        check('undo leaves the newer headline alone', await page.locator('#f-title').inputValue() === 'A wholly new headline typed in classic', await page.locator('#f-title').inputValue());
      } catch (error) { check(`L5 ran to the end`, false, error.message.slice(0, 200)); await page.unroute('**/canvas').catch(() => {}); }

      // L6: "www." is offered as https.
      try {
        await canvas(page, await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'Visit us.' }] }));
        await select(page, 0, 'us');
        answer = ['www.example.org', 'https://www.example.org'];
        await page.keyboard.press('Control+k');
        check('a link typed as www. is offered with https://', (await texts(page))[0] === 'Visit [us](https://www.example.org).', await texts(page));
        answer = null;
      } catch (error) { check(`L6 ran to the end`, false, error.message.slice(0, 200)); await page.unroute('**/canvas').catch(() => {}); }

      // L8 and plain words.
      try {
        await canvas(page, await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'One.' }, { id: 't', type: 'text', text: '| a | b |\n|---|---|\n| 1 | 2 |' }, { id: 'z', type: 'text', text: 'End.' }] }));
        await caretIn(page, 0);
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Delete');
        check('a removed table paragraph is called a paragraph, not a photo', /Removed with the selection: 1 paragraph/.test(await note(page)) && !/photo/i.test(await note(page)), await note(page));
        await page.locator('.cv-bar [data-command=add]').click();
        const offered = await page.locator('[data-canvas-menu] button').allInnerTexts();
        check('parts are offered in plain words', offered.includes('Two columns') && offered.some((t) => t.startsWith('Photo')) && !offered.some((t) => /module|section/i.test(t)), offered);
        await page.keyboard.press('Escape');
      } catch (error) { check(`L8 and plain words ran to the end`, false, error.message.slice(0, 200)); await page.unroute('**/canvas').catch(() => {}); }

      // The bar: on a wide screen one quiet row; formats stay reachable by keyboard.
      try {
        await canvas(page, await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'Words here.' }] }));
        await caretIn(page, 0);
        const shownBar = () => page.locator('.cv-bar button:visible').allInnerTexts();
        check('with a mouse the bar holds Add, Undo, Redo and the part’s actions', JSON.stringify(await shownBar()) === JSON.stringify(['+ Add', 'Photos', 'Undo', 'Redo', '⠿ Drag', 'Move up', 'Move down', 'Settings', 'Remove']), await shownBar());
        check('in one row', (await page.locator('.cv-bar').boundingBox()).height < 70);
        await page.keyboard.press('Alt+F10');
        check('Alt+F10 with nothing selected brings the formats to the caret', await F(page).locator('.cv-pop').isVisible() && JSON.stringify(await F(page).locator('.cv-pop button:visible').allInnerTexts()) === JSON.stringify(['Heading', 'Quote', 'Text']));
        await page.keyboard.press('Enter');
        check('and they work from the keyboard', (await blocks(page))[0].type === 'heading', await blocks(page));
        await caretIn(page, 0);
        await page.keyboard.press('Alt+F10');
        await page.keyboard.press('Escape');
        await page.keyboard.type(' Z');
        check('Escape goes back to the words', (await texts(page))[0].endsWith(' Z') && await F(page).locator('.cv-pop').isHidden(), await texts(page));
        await page.setViewportSize({ width: 390, height: 800 });
        await caretIn(page, 0);
        await until(async () => (await shownBar())[0] === 'Bold');
        check('on a phone the formats come first while words are written, in one row', (await shownBar())[0] === 'Bold' && (await page.locator('.cv-bar').boundingBox()).height < 70, await shownBar());
        await page.setViewportSize({ width: 1280, height: 900 });
      } catch (error) { check(`The bar ran to the end`, false, error.message.slice(0, 200)); await page.unroute('**/canvas').catch(() => {}); }

      // M5: a long paragraph stays quick to type into.
      try {
        for (const [size, limit] of [[10_000, 45], [18_800, 90]]) {
          const long = 'some words of a very long made-up paragraph '.repeat(Math.ceil(size / 44)).slice(0, size).trim();
          await canvas(page, await draft({ storyBlocks: [{ id: 'a', type: 'text', text: long }] }));
          await caretIn(page, 0);
          await page.keyboard.type('ab');
          const from = Date.now();
          await page.keyboard.type('twenty characters ok');
          const each = (Date.now() - from) / 20;
          console.log(`   ${size} characters: ${each.toFixed(0)} ms a key`);
          check(`${size} characters in one paragraph: a key is quick (under ${limit} ms)`, each < limit && (await texts(page))[0].endsWith('abtwenty characters ok'), each);
        }
      } catch (error) { check(`M5 ran to the end`, false, error.message.slice(0, 200)); await page.unroute('**/canvas').catch(() => {}); }

      // L10: the canvas's code is fetched only when it is shown.
      try {
        const fresh = await open();
        const fetched = [];
        fresh.on('response', async (r) => { if (r.url().endsWith('.js')) fetched.push(await r.text().catch(() => '')); });
        await fresh.goto(`${BASE}/admin/drafts/${await draft({ storyBlocks: PARAS })}`, { waitUntil: 'networkidle' });
        const has = () => fetched.some((code) => code.includes('This part has no text to type into'));
        const before = has();
        await fresh.locator('[data-canvas-toggle]').click();
        await ready(fresh);
        check('the classic editor does not download the new editor’s code until it is asked for', !before && await until(has));
        await fresh.context().close();
      } catch (error) { check(`L10 ran to the end`, false, error.message.slice(0, 200)); await page.unroute('**/canvas').catch(() => {}); }

      await page.context().close();
    },
    async switch() {
      const id = await draft({ storyBlocks: PARAS });
      const page = await open();
      await page.goto(`${BASE}/admin/drafts/${id}`);
      check('the classic editor is the default: the canvas is hidden and the story cards show', await page.locator('#canvas-editor').isHidden() && await page.locator('#story-builder').isVisible());
      await page.locator('#module-outline [data-select-module]').first().click();
      await page.locator('[data-module-field=text]').fill('Typed in the classic editor, not saved.');
      await page.locator('[data-canvas-toggle]').click();
      await ready(page);
      check('switching keeps unsaved text', await F(page).locator('#article-body').innerText().then((t) => t.includes('Typed in the classic editor, not saved.')));
      // Issue #223: the photos and details are no longer cards under the story but in the one side panel.
      check('the canvas replaces the story card and the title fields; photos and details are in the side panel', await page.locator('#story-builder').isHidden() && await page.locator('[data-classic-words]').isHidden() && await page.locator('#studio-panel-pictures #photos').isVisible() && await page.locator('#ed-details').isHidden());
      await caretIn(page, 0);
      await page.keyboard.type(' And on the page.');
      await page.locator('[data-canvas-toggle]').click();
      check('one press goes back, with what was typed on the page', await page.locator('#story-builder').isVisible() && (await texts(page))[0] === 'Typed in the classic editor, not saved. And on the page.' && await page.locator('#f-body').inputValue() === 'Typed in the classic editor, not saved. And on the page.');
      await page.locator('[data-canvas-toggle]').click();
      await ready(page);
      await save(page);
      check('the same Save saves what was typed on the canvas', JSON.parse(row(id).story_blocks)[0].text.endsWith('And on the page.'));
      await page.reload();
      await ready(page);
      check('the choice is remembered', await page.locator('#canvas-editor').isVisible() && (await page.locator('[data-canvas-toggle]').innerText()) === 'Back to the classic editor');
      const stored = await page.evaluate(() => localStorage.getItem('imc.storyEditor.view.v1'));
      check('the choice is kept per person and holds no story text', stored === JSON.stringify({ [editor.id]: 'canvas' }), stored);
      const other = person('Synthetic Colleague');
      await page.context().addCookies([{ name: '__Host-imc_session', value: other.token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
      await page.reload();
      check('another person on the same computer gets their own choice (classic)', await page.locator('#canvas-editor').isHidden());
      await page.evaluate(() => localStorage.setItem('imc.storyEditor.view.v1', '{broken'));
      await page.reload();
      check('a broken stored choice means classic', await page.locator('#story-builder').isVisible());
      await page.context().close();
      const noJs = await open(editor, { javaScriptEnabled: false });
      await noJs.goto(`${BASE}/admin/drafts/${id}`);
      check('without JavaScript there is no canvas and no button', await noJs.locator('[data-canvas-toggle]').isHidden() && await noJs.locator('#canvas-editor').isHidden() && await noJs.locator('#f-title').isVisible());
      await noJs.context().close();
    },

    async lossless() {
      const { id } = await richDraft();
      const before = row(id);
      const page = await open();
      let warned = false;
      page.on('dialog', (d) => { warned = d.type() === 'beforeunload' || warned; return d.accept(); });
      await canvas(page, id);
      await sleep(900);
      const same = await texts(page);
      for (let n = 0; n < await F(page).locator('#article-body [data-unit]').count(); n++) { await caretIn(page, n, 'start'); await page.keyboard.press('End'); await page.keyboard.press('ArrowLeft'); }
      await F(page).locator('[data-title]').click();
      await F(page).locator('[data-dek]').click();
      await F(page).locator('.cv-island img').first().click();
      check('opening, focusing and moving the caret changes no module', JSON.stringify(await texts(page)) === JSON.stringify(same));
      await sleep(21_000); // longer than the autosave timer
      check('nothing is saved by looking: same version, same modules, same body', row(id).updated_at === before.updated_at && row(id).story_blocks === before.story_blocks && row(id).body === before.body);
      check('the Markdown heading inside a paragraph is shown, not typed into, with a way to edit it', await F(page).locator('[data-island][data-module-id=m17] [data-edit-as-text]').isVisible() && await F(page).locator('[data-island][data-module-id=m17] h2').count() === 1);
      await page.reload();
      await ready(page);
      check('no leave warning after only looking', !warned);
      await save(page);
      check('saving without a change alters nothing', row(id).story_blocks === before.story_blocks && row(id).body === before.body && row(id).title === before.title, [row(id).story_blocks, before.story_blocks]);
      await caretIn(page, 0);
      await page.keyboard.type('!');
      await save(page);
      const was = JSON.parse(before.story_blocks), now = JSON.parse(row(id).story_blocks);
      check('typing one character changes only that module', now.length === was.length && now.every((b, i) => i === 0 || JSON.stringify(b) === JSON.stringify(was[i])) && now[0].text === was[0].text.replace('(https://example.org/a).', '(https://example.org/a).!'), now[0].text);
      await F(page).locator('[data-module-id=m17] [data-edit-as-text]').click();
      check('“Edit as text” opens the classic text box for that module', await page.locator('[data-module-field=text]').inputValue().then((v) => v.includes('## a Markdown heading')) && await page.locator('#studio-panel-module').isVisible());
      await page.locator('[data-module-field=text]').fill('Plain now.');
      check('what is changed in the sidebar shows on the page', await until(async () => (await F(page).locator('[data-module-id=m17] p').innerText()) === 'Plain now.'));
      await page.context().close();
    },

    async typing() {
      const id = await draft({ storyBlocks: PARAS });
      const page = await open();
      await canvas(page, id);
      const units = F(page).locator('#article-body [data-unit]');
      await caretIn(page, 0);
      await page.keyboard.type(' "Quoted" *stars* [x] # 1.');
      check('typed Markdown characters are stored so that they stay characters', (await texts(page))[0] === 'Alpha beta gamma. "Quoted" \\*stars\\* \\[x\\] # 1.\n\nSecond paragraph.', await texts(page));
      await page.keyboard.press('Enter');
      await page.keyboard.type('- not a list');
      check('Enter starts a new paragraph; a line that would be a list is escaped', (await texts(page))[0].split('\n\n')[1] === '\\- not a list' && await units.count() === 3, await texts(page));
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('same paragraph');
      check('Shift+Enter breaks the line inside the paragraph', (await texts(page))[0].split('\n\n')[1] === '\\- not a list\\\nsame paragraph' && await units.count() === 3, await texts(page));
      await caretIn(page, 1, 'start');
      await page.keyboard.press('Backspace');
      check('Backspace at the start joins the paragraph above', await units.count() === 2 && (await units.first().innerText()).includes('# 1.- not a list'), await texts(page));
      await page.keyboard.press('Control+z');
      check('Ctrl+Z puts the paragraphs back', await units.count() === 3);
      await page.keyboard.press('Control+Shift+z');
      check('Ctrl+Shift+Z redoes', await units.count() === 2);
      await page.keyboard.press('Control+z');
      await caretIn(page, 1);
      await page.keyboard.press('Delete');
      check('Delete at the end of a paragraph pulls up the next one', await units.count() === 2 && (await units.nth(1).innerText()).includes('same paragraphSecond paragraph.'), await texts(page));
      await page.keyboard.press('Control+z');

      await caretIn(page, 2);
      await page.keyboard.press('Home');
      await page.keyboard.type('Start: ');
      await page.keyboard.press('End');
      await page.keyboard.type(' End.');
      check('Home and End go to the ends of the line', (await units.nth(2).innerText()) === 'Start: Second paragraph. End.');
      await page.keyboard.press('Control+a');
      await page.keyboard.type('All new words');
      check('select all and type replaces the story text', JSON.stringify(await texts(page)) === '["All new words"]', await texts(page));
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+z');
      check('undo brings the whole story back', (await texts(page))[0].includes('Start: Second paragraph. End.') || (await texts(page))[0].includes('Second paragraph.'), await texts(page));

      // Selecting words: the dark tool bar.
      await canvas(page, await draft({ storyBlocks: [{ id: 'one', type: 'text', text: 'Alpha beta gamma.\n\nMiddle line.\n\nStart: Second paragraph. End.' }] }));
      await select(page, 2, 'Second');
      check('selecting words shows a small tool bar with the six choices, beside the words', await until(() => F(page).locator('.cv-pop').isVisible()) && JSON.stringify(await F(page).locator('.cv-pop button').allInnerTexts()) === JSON.stringify(['B', 'I', 'Link', 'Heading', 'Quote', 'Text']));
      const covers = await F(page).locator('.cv-pop').evaluate((pop) => { const a = pop.getBoundingClientRect(), b = pop.ownerDocument.getSelection().getRangeAt(0).getBoundingClientRect(); return a.bottom > b.top + 1 && a.top < b.bottom - 1 && a.right > b.left && a.left < b.right; });
      check('the tool bar does not cover the selected words', !covers);
      await F(page).locator('.cv-pop [data-command=bold]').click();
      check('Bold', (await texts(page))[0].includes('**Second**') && await F(page).locator('.cv-pop [data-command=bold]').getAttribute('aria-pressed') === 'true', await texts(page));
      await page.keyboard.press('Control+i');
      check('Ctrl+I adds italic to the same selection', (await texts(page))[0].includes('***Second***'), await texts(page));
      await page.keyboard.press('Control+i');
      await page.keyboard.press('Control+b');
      check('pressing again takes the formats off', !(await texts(page))[0].includes('*Second*'), await texts(page));
      page.once('dialog', (d) => d.accept('javascript:alert(1)'));
      await F(page).locator('.cv-pop [data-command=link]').click();
      check('a script address is refused and said', !(await texts(page))[0].includes('javascript:') && (await note(page)).includes('Links can start with'));
      page.once('dialog', (d) => d.accept('https://example.org/x (1)'));
      await page.keyboard.press('Control+k');
      check('Link makes an http link with the address encoded', (await texts(page))[0].includes('[Second](https://example.org/x%20%281%29)'), await texts(page));
      await select(page, 2, 'paragraph');
      await F(page).locator('.cv-pop [data-command=heading]').click();
      let now = await blocks(page);
      check('Heading turns the paragraph into a heading module', now.some((b) => b.type === 'heading' && b.text === 'Start: Second paragraph. End.'), now);
      check('it says that headings lose bold and links', (await note(page)).includes('plain text'));
      await F(page).locator('#article-body h2[data-unit]').evaluate((h) => { const d = h.ownerDocument; d.getElementById('article-body').focus(); d.getSelection().setBaseAndExtent(h.firstChild, 0, h.firstChild, 0); });
      await page.keyboard.press('Backspace');
      now = await blocks(page);
      check('Backspace at the start of a heading turns it back into text', !now.some((b) => b.type === 'heading') && now.some((b) => b.text === 'Start: Second paragraph. End.'), now);
      await select(page, 2, 'Second');
      await F(page).locator('.cv-pop [data-command=quote]').click();
      check('Quote', (await blocks(page)).some((b) => b.type === 'quote' && b.text === 'Start: Second paragraph. End.'), await blocks(page));
      await select(page, 2, 'Second');
      await F(page).locator('.cv-pop [data-command=text]').click();
      check('Text turns it back', (await blocks(page)).every((b) => b.type === 'text'));

      // The keyboard way to the tool bar.
      await select(page, 0, 'Alpha');
      await until(() => F(page).locator('.cv-pop').isVisible());
      await page.keyboard.press('Alt+F10');
      check('Alt+F10 moves to the tool bar', await (await frameOf(page)).evaluate(() => document.activeElement.closest('.cv-pop') !== null));
      await page.keyboard.press('ArrowRight');
      check('arrows move between its buttons, one of which is the Tab stop', await (await frameOf(page)).evaluate(() => document.activeElement.dataset.command === 'italic' && document.querySelectorAll('.cv-pop button[tabindex="0"]').length === 1));
      await page.keyboard.press('Escape');
      check('Escape goes back to the words', await (await frameOf(page)).evaluate(() => document.getSelection().toString() === 'Alpha'));

      // Headline and summary.
      // The header is drawn again (a photo credit here) while the headline has the caret: the caret must not move.
      await F(page).locator('[data-title]').click();
      await F(page).locator('[data-title]').evaluate((h) => { const s = h.ownerDocument.getSelection(); s.selectAllChildren(h); s.collapseToEnd(); });
      const drawn = page.waitForResponse((r) => r.url().endsWith('/canvas'));
      await page.evaluate(() => { const el = document.querySelector('[name=author]'); el.value = 'Another Synthetic Writer'; el.dispatchEvent(new Event('input', { bubbles: true })); });
      await drawn;
      await sleep(200);
      await page.keyboard.type('?');
      check('the caret stays in the headline while the page around it is drawn again', (await page.locator('#f-title').inputValue()).endsWith('?'), await page.locator('#f-title').inputValue());
      await page.keyboard.press('Backspace');
      await F(page).locator('[data-title]').click();
      await page.keyboard.press('End');
      await page.keyboard.type(' <b>now</b>');
      check('the headline is typed in place into the same field, as plain text', await page.locator('#f-title').inputValue() === 'Synthetic canvas story <b>now</b>' && await F(page).locator('[data-title] b').count() === 0 && (await page.locator('.ed-headline').innerText()).includes('<b>now</b>'), await page.locator('#f-title').inputValue());
      await page.keyboard.press('Enter');
      await page.keyboard.type('A summary typed on the page');
      check('Enter in the headline goes to the summary', await page.locator('input[name=dek]').inputValue() === 'A summary typed on the page');
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+z');
      check('the same undo covers the headline and summary', await until(async () => (await page.locator('input[name=dek]').inputValue()) === '' && (await F(page).locator('[data-dek]').innerText()).trim() === ''), await page.locator('input[name=dek]').inputValue());
      await F(page).locator('[data-title]').click();
      await page.locator('#f-title').evaluate((el) => { el.value = 'T'.repeat(139); el.dispatchEvent(new Event('input', { bubbles: true })); });
      await until(async () => (await F(page).locator('[data-title]').innerText()).length === 139);
      await F(page).locator('[data-title]').click();
      await page.keyboard.press('End');
      await page.keyboard.type('abc');
      const long = await page.locator('#f-title').inputValue();
      check('the headline stops at its limit and says so', long.length === 140 && (await note(page)).includes('140 characters'), long.length);
      await page.keyboard.press('Control+z');
      await save(page);

      // A keyboard that joins two modules by itself (it can't be stopped on some phones) is not believed.
      await canvas(page, await draft({ storyBlocks: [{ id: 'one', type: 'text', text: 'First module.' }, { id: 'two', type: 'text', text: 'Second module.' }] }));
      await caretIn(page, 0);
      await F(page).locator('#article-body').evaluate((host) => {
        const d = host.ownerDocument, [a, b] = host.querySelectorAll('[data-module-id]');
        const moved = b.querySelector('p').textContent; b.remove();
        a.querySelector('p').append(moved);
        host.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
      });
      check('parts joined behind the editor’s back are drawn again: nothing doubled, nothing lost', JSON.stringify(await texts(page)) === '["First module.","Second module."]' && await F(page).locator('#article-body [data-unit]').count() === 2, await texts(page));
      // Never a trap.
      await caretIn(page, 0);
      let left = false;
      for (let i = 0; i < 12 && !left; i++) { await page.keyboard.press('Tab'); left = await page.evaluate(() => document.activeElement.tagName !== 'IFRAME'); }
      check('Tab leaves the page: no keyboard trap', left);
      // Spell check and dictation: the browser's own.
      check('spell check is on in the story and the headline', await F(page).locator('#article-body').evaluate((e) => e.spellcheck) && await F(page).locator('[data-title]').evaluate((e) => e.spellcheck));
      // Spell check replaces a word the way Chrome does it.
      await select(page, 0, 'First');
      await (await frameOf(page)).evaluate(() => document.execCommand('insertText', false, 'Omega'));
      check('a replacement by the browser (spell check, dictation) is stored', (await texts(page))[0] === 'Omega module.', await texts(page));
      // Arrow keys across parts.
      await caretIn(page, 0, 'start');
      await page.keyboard.press('ArrowLeft');
      check('arrow keys leave the story into the summary', await (await frameOf(page)).evaluate(() => document.activeElement.hasAttribute('data-dek')));
      await page.keyboard.press('ArrowDown');
      check('and back', await (await frameOf(page)).evaluate(() => document.getSelection().anchorNode.parentElement.closest('#article-body') !== null));
      await page.context().close();
    },

    async paste() {
      const id = await draft({ storyBlocks: [{ id: 'one', type: 'text', text: 'Before. After.' }] });
      const page = await open();
      await canvas(page, id);
      const place = async () => F(page).locator('#article-body [data-unit]').first().evaluate((u) => { const d = u.ownerDocument; d.getElementById('article-body').focus(); d.getSelection().setBaseAndExtent(u.firstChild, 8, u.firstChild, 8); });
      const word = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"><style>p.MsoNormal{margin:0;font-family:Calibri}</style><!--[if gte mso 9]><xml><w:WordDocument><w:View>Normal</w:View></w:WordDocument></xml><![endif]--></head><body lang=EN-US style='tab-interval:.5in'><!--StartFragment-->
<h1>Synthetic Harvest Weekend<o:p></o:p></h1>
<p class=MsoNormal><span style='font-size:12.0pt;color:red'>The <b style='mso-bidi-font-weight:normal'>made-up</b> committee met on <i>Tuesday</i>.<o:p></o:p></span></p>
<p class=MsoListParagraphCxSpFirst style='text-indent:-.25in;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>\u00b7<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>Bring chairs<o:p></o:p></p>
<p class=MsoListParagraphCxSpLast style='text-indent:-.25in;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>\u00b7&nbsp;</span><![endif]>Bring soup<o:p></o:p></p>
<p class=MsoNormal><img src="file:///C:/synthetic.png" alt="x"><o:p></o:p></p>
<!--EndFragment--></body></html>`;
      await place();
      await paste(page, word, 'Synthetic Harvest Weekend');
      let now = await blocks(page);
      check('Word: heading, bold, italic and bulleted list become modules, in place', JSON.stringify(now.map((b) => [b.type, b.text ?? b.items])) === JSON.stringify([['text', 'Before.'], ['heading', 'Synthetic Harvest Weekend'], ['text', 'The **made-up** committee met on *Tuesday*.'], ['list', ['Bring chairs', 'Bring soup']], ['text', 'After.']]), now);
      check('Word: no styles, comments or bullets of its own come along', !/Mso|font|color|·|mso|<|StartFragment/.test(JSON.stringify(now)));
      check('a pasted picture is refused with a sentence', (await note(page)).includes('Pictures can’t be pasted'));
      await page.keyboard.press('Control+z');
      check('one undo takes the whole paste back', JSON.stringify(await texts(page)) === '["Before. After."]', await texts(page));

      await place();
      await paste(page, '<p>Intro.</p><blockquote><p>A made-up first line of a quotation.</p><p>And its <b>second</b> paragraph.</p></blockquote><blockquote><p>Another quotation.</p></blockquote>', 'x');
      now = await blocks(page);
      check('a quotation of two paragraphs pastes as one quote; two quotations stay two', JSON.stringify(now.filter((b) => b.type === 'quote').map((b) => b.text)) === JSON.stringify(['A made-up first line of a quotation.\n\nAnd its **second** paragraph.', 'Another quotation.']), now);
      await page.keyboard.press('Control+z');
      check('in one undo step', JSON.stringify(await texts(page)) === '["Before. After."]', await texts(page));

      const docs = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-synthetic"><p dir="ltr" style="line-height:1.38;margin-top:0pt"><span style="font-size:11pt;font-family:Arial;font-weight:400;font-style:normal">A </span><span style="font-weight:700">bold</span><span style="font-weight:400"> and </span><span style="font-style:italic">slanted</span><span> note with </span><a href="https://example.org/note"><span style="text-decoration:underline">a link</span></a><span>.</span></p><br><ul><li dir="ltr"><p dir="ltr" role="presentation"><span>First item</span></p></li><li><p><span>Second item</span></p></li></ul><p dir="ltr"><span>The end.</span></p></b>';
      await place();
      await paste(page, docs, 'A bold and slanted note');
      now = await blocks(page);
      check('Google Docs: only the marked words are bold or italic, the link stays, the list stays', JSON.stringify(now.map((b) => b.text ?? b.items)) === JSON.stringify(['Before. A **bold** and *slanted* note with [a link](https://example.org/note).', ['First item', 'Second item'], 'The end.After.']), now);
      await page.keyboard.press('Control+z');

      const outlook = '<html><body><div class="WordSection1"><p class="MsoNormal"><span style="color:black">Hi all,<o:p></o:p></span></p><p class="MsoNormal"><o:p>&nbsp;</o:p></p><div style="border:none;border-top:solid #E1E1E1 1.0pt"><p class="MsoNormal">Please see the <a href="https://example.org/agenda">agenda</a> and <a href="javascript:alert(1)">not this</a>.<o:p></o:p></p></div><blockquote style="margin-left:.5in"><p class="MsoNormal">Quoted from an earlier note.</p></blockquote><script>parent.__pwned=1;window.__pwned=1</script><img src="x" onerror="parent.__pwned=2"><table><tr><td>Cell one</td><td>Cell two</td></tr></table></div></body></html>';
      await place();
      await paste(page, outlook, 'Hi all');
      await sleep(300);
      now = await blocks(page);
      check('Outlook: paragraphs, the good link and the quote come in; the script address does not', JSON.stringify(now.map((b) => [b.type, b.text])) === JSON.stringify([['text', 'Before. Hi all,\n\nPlease see the [agenda](https://example.org/agenda) and not this.'], ['quote', 'Quoted from an earlier note.'], ['text', 'Cell one Cell twoAfter.']]), now);
      check('nothing in pasted HTML runs', await page.evaluate(() => window.__pwned === undefined) && await (await frameOf(page)).evaluate(() => window.__pwned === undefined && !document.querySelector('#article-body :is(script, img, table, [style])')));
      await page.keyboard.press('Control+z');

      await place();
      await paste(page, '', 'Plain one\nsame paragraph\n\n<script>x</script> **not bold**');
      now = await blocks(page);
      check('plain text: blank lines part paragraphs, single ones break lines, and markup stays characters', now[0].text === 'Before. Plain one\\\nsame paragraph\n\n<script>x</script> \\*\\*not bold\\*\\*After.', now[0].text);
      await page.keyboard.press('Control+z');

      // The real clipboard path, with a real key press.
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.evaluate(() => navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob(['<p>From <em>the clipboard</em></p>'], { type: 'text/html' }), 'text/plain': new Blob(['From the clipboard'], { type: 'text/plain' }) })]));
      await place();
      await page.keyboard.press('Control+v');
      check('a real paste from the clipboard does the same', await until(async () => (await texts(page))[0] === 'Before. From *the clipboard*After.'), await texts(page));
      await page.keyboard.press('Control+z');

      await place();
      await paste(page, '', 'z'.repeat(20_000));
      check('a paste that would overfill the story is refused whole, and said', JSON.stringify(await texts(page)) === '["Before. After."]' && (await note(page)).includes('Nothing was added'), await note(page));
      // Copy and cut across paragraphs.
      await caretIn(page, 0);
      await page.keyboard.press('Enter');
      await page.keyboard.type('Cut me.');
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+x');
      check('cut across paragraphs takes them out and fills the clipboard', JSON.stringify(await texts(page)) === '[""]' && (await page.evaluate(() => navigator.clipboard.readText())).includes('Cut me.'), await texts(page));
      await page.keyboard.press('Control+v');
      check('and pasting puts them back', (await texts(page)).join(' ').includes('Cut me.'), await texts(page));
      await (await frameOf(page)).evaluate(() => { const d = new DataTransfer(); d.items.add(new File(['x'], 'x.png', { type: 'image/png' })); document.getElementById('article-body').dispatchEvent(new DragEvent('drop', { dataTransfer: d, bubbles: true, cancelable: true })); });
      // Dropped pictures are uploaded now (issue #222, test-canvas-drag.mjs); one that is no picture is refused.
      check('a dropped file that is no picture is refused with a sentence', await until(async () => (await note(page)).startsWith('Photos must be JPG, PNG, WebP or AVIF images.')), await note(page));
      await page.context().close();
    },

    async ime() {
      const id = await draft({ storyBlocks: [{ id: 'one', type: 'text', text: 'Start \n\nEnd' }].map((b) => ({ ...b, text: 'Start\n\nEnd' })) });
      const page = await open();
      await canvas(page, id);
      await caretIn(page, 0);
      const cdp = await page.context().newCDPSession(page);
      await page.keyboard.type(' ');
      for (const text of ['n', 'に', 'にほ', 'にほん']) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
      await page.evaluate(() => document.getElementById('draft-form').requestSubmit()); // a save lands in the middle of composing
      await sleep(500);
      await cdp.send('Input.insertText', { text: '日本' });
      await sleep(200);
      check('composed text goes in once, in place', (await texts(page))[0] === 'Start 日本\n\nEnd', await texts(page));
      await caretIn(page, 0);
      await page.keyboard.type('!');
      check('typing goes on after composing, with the caret where it was', (await texts(page))[0] === 'Start 日本!\n\nEnd', await texts(page));
      await page.keyboard.press('Control+a');
      await cdp.send('Input.imeSetComposition', { text: 'か', selectionStart: 1, selectionEnd: 1 });
      await cdp.send('Input.insertText', { text: '漢' });
      await sleep(200);
      check('composing over a selection of several paragraphs replaces them', JSON.stringify(await texts(page)) === '["漢"]', await texts(page));
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+z');
      check('and undo brings them back', (await texts(page))[0].includes('End'), await texts(page));
      await page.context().close();
    },

    async modules() {
      const id = await draft({ storyBlocks: [{ id: 'one', type: 'text', text: 'Only paragraph.' }] });
      await addPhotos(id, 2);
      const page = await open();
      page.on('dialog', (d) => d.accept());
      await canvas(page, id);
      const names = { text: 'Paragraph', heading: 'Heading', quote: 'Quote', list: 'List', pullquote: 'Pull quote', factbox: 'Fact box', timeline: 'Timeline', qa: 'Questions and answers', image: 'Photo', gallery: 'Photo gallery', flyer: 'Flyer', video: 'Video', audio: 'Audio', button: 'Button', divider: 'Divider', section: 'Two columns' };
      const menu = page.locator('[data-canvas-menu]');
      const addFromMenu = async (label) => {
        await page.locator('.cv-bar [data-command=add]').click();
        await menu.locator('button', { hasText: new RegExp(`^${label.replace('/', '\\/')}$`) }).click();
      };
      const toEnd = async () => { const last = F(page).locator('#article-body [data-unit], #article-body [data-island]').last(); if (await last.getAttribute('data-island') !== null) await last.focus(); else await caretIn(page, await F(page).locator('#article-body [data-unit]').count() - 1); };
      const failed = [];
      for (const [type, label] of Object.entries(names)) {
        await toEnd();
        const before = await blocks(page);
        await addFromMenu(label);
        const after = await blocks(page);
        const added = after.filter((b) => !before.some((x) => x.id === b.id));
        if (!added.some((b) => b.type === type)) { failed.push(`${type}: not added`); continue; }
        const wanted = added.find((b) => b.type === type);
        if (!(await until(async () => await F(page).locator(`#article-body [data-module-id="${wanted.id}"], #article-body [data-section="${wanted.id}"]`).count() === 1, 3000))) failed.push(`${type}: not on the page`);
      }
      check('every module type can be added with + and appears on the page', !failed.length, failed);
      check('the + menu offers the same modules as the Modules tab', (await (async () => { await toEnd(); await page.locator('.cv-bar [data-command=add]').click(); const all = await menu.locator('button').allInnerTexts(); await page.keyboard.press('Escape'); return all; })()).length === Object.keys(names).length);
      check('the parts without words are focusable and named by their type', await (await frameOf(page)).evaluate(() => [...document.querySelectorAll('[data-island]')].every((e) => e.tabIndex === 0 && /, part \d+ of \d+/.test(e.getAttribute('aria-label')))));
      check('the parts with words are named text boxes', await (await frameOf(page)).evaluate(() => [...document.querySelectorAll('#article-body [data-canvas=text]')].every((e) => /part \d+ of \d+/.test(e.getAttribute('aria-label') || e.getAttribute('aria-description') || ''))));

      // Slash on an empty paragraph.
      await toEnd();
      await page.keyboard.press('Enter');
      if ((await F(page).locator('#article-body [data-unit]').last().innerText()).trim()) await page.keyboard.press('Enter');
      const count = (await blocks(page)).length;
      await page.keyboard.type('/');
      check('“/” in an empty paragraph opens the same menu', await menu.isVisible() && await menu.locator('button').count() === 16); // Audio is the sixteenth (issue #257)
      await page.keyboard.press('Escape');
      check('Escape closes it and keeps the typed slash', await menu.isHidden() && (await F(page).locator('#article-body [data-unit]').allInnerTexts()).some((t) => t.trim() === '/'));
      await page.keyboard.press('Backspace');
      await page.keyboard.type('/');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await page.keyboard.type('From the slash menu');
      check('arrows and Enter choose from it by keyboard, and the caret is in the new part', JSON.stringify(await blocks(page)).includes('"text":"From the slash menu"') && (await blocks(page)).length >= count, await texts(page));
      await page.keyboard.type(' a/b');
      check('a slash anywhere else is an ordinary character', await menu.isHidden() && JSON.stringify(await blocks(page)).includes('"text":"From the slash menu a/b"'), await texts(page));

      // Selecting, moving and removing by keyboard.
      const list = await blocks(page);
      const divider = list.find((b) => b.type === 'divider');
      const at = list.indexOf(divider);
      await F(page).locator(`[data-island][data-module-id="${divider.id}"]`).focus();
      await page.keyboard.press('Alt+Shift+ArrowUp');
      check('Alt+Shift+Up moves a part', (await blocks(page)).findIndex((b) => b.id === divider.id) === at - 1);
      check('the move is announced', (await page.locator('[data-canvas-live]').innerText()).includes('Moved up'));
      await sleep(900); // the server draws the page again
      check('the part keeps the focus while the page is drawn again, so it can be moved on', await (await frameOf(page)).evaluate((id) => document.activeElement?.dataset.moduleId === id, divider.id));
      await page.locator('.cv-bar [data-command=down]').click();
      check('Move down on the bar moves it back', (await blocks(page)).findIndex((b) => b.id === divider.id) === at);
      await F(page).locator(`[data-island][data-module-id="${divider.id}"]`).focus();
      await page.keyboard.press('Delete');
      check('Delete removes the focused part, and it is announced', !(await blocks(page)).some((b) => b.id === divider.id) && (await page.locator('[data-canvas-live]').innerText()).includes('removed'));
      await page.locator('.cv-bar [data-command=undo]').click();
      check('Undo brings it back, Redo takes it away', (await blocks(page)).some((b) => b.id === divider.id));
      await page.locator('.cv-bar [data-command=redo]').click();
      check('Redo', !(await blocks(page)).some((b) => b.id === divider.id));

      // Settings in the Module tab.
      const button = (await blocks(page)).find((b) => b.type === 'button');
      await F(page).locator(`[data-island][data-module-id="${button.id}"]`).focus();
      await page.keyboard.press('Enter');
      check('Enter on a part opens its settings in the Module tab', await page.locator('#studio-panel-module').isVisible() && await page.evaluate(() => document.activeElement.closest('#module-fields') !== null));
      await page.locator('[data-module-field=label]').fill('Come along');
      await page.locator('[data-module-field=url]').fill('https://example.org/come');
      check('what is set there is drawn on the page by the server', await until(async () => (await F(page).locator(`[data-island][data-module-id="${button.id}"] a.btn`).innerText()) === 'Come along'));
      const video = (await blocks(page)).find((b) => b.type === 'video');
      await F(page).locator(`[data-island][data-module-id="${video.id}"]`).click();
      await page.locator('[data-module-field=url]').fill('https://vimeo.com/123456');
      check('a video is shown as a link only', await until(async () => await F(page).locator(`[data-module-id="${video.id}"] a`).count() === 1) && await F(page).locator('iframe, video').count() === 0);
      // A list, item by item.
      const items = (await blocks(page)).find((b) => b.type === 'list');
      await F(page).locator(`[data-module-id="${items.id}"] li`).first().evaluate((li) => { const d = li.ownerDocument; d.getElementById('article-body').focus(); d.getSelection().collapse(li, 0); });
      await page.keyboard.type('Alpha');
      await page.keyboard.press('Enter');
      await page.keyboard.type('Beta');
      check('Enter in a list adds an item', JSON.stringify((await blocks(page)).find((b) => b.id === items.id).items) === '["Alpha","Beta"]');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.keyboard.type('Out of the list');
      const after = await blocks(page);
      check('Enter on an empty item leaves the list', JSON.stringify(after.find((b) => b.id === items.id).items) === '["Alpha","Beta"]' && after[after.findIndex((b) => b.id === items.id) + 1].text.startsWith('Out of the list'), after.map((b) => b.text ?? b.items ?? b.type));
      // Sections: typing in a column.
      const section = (await blocks(page)).find((b) => b.type === 'section');
      await F(page).locator(`[data-section="${section.id}"] [data-unit]`).first().click();
      await page.keyboard.type('In the column');
      check('text in a section column is edited in place', JSON.stringify((await blocks(page)).find((b) => b.id === section.id).content).includes('In the column'));
      await save(page);
      check('all of it saves through the ordinary save', JSON.parse(row(id).story_blocks).length === (await blocks(page)).length && /Last saved/.test(await page.locator('#save-status').innerText()), await page.locator('#save-status').innerText());

      // The gutter beside the part pointed at.
      await page.setViewportSize({ width: 1600, height: 900 });
      await sleep(500);
      await F(page).locator('#article-body p[data-unit]').first().hover();
      check('a + and a handle appear beside the part pointed at', await until(() => F(page).locator('.cv-gutter').isVisible()) && await F(page).locator('.cv-gutter button:visible').count() === 2);
      check('both are 44px', await F(page).locator('.cv-gutter button:visible').evaluateAll((list) => list.every((b) => b.offsetWidth >= 44 && b.offsetHeight >= 44)));
      await F(page).locator('.cv-gutter button').first().click();
      check('the + beside a part opens the menu', await menu.isVisible());
      await page.keyboard.press('Escape');
      await page.context().close();
    },

    // Issue #354: a field changed back while the page is being drawn for the change must not leave the old answer on screen.
    async redraw() {
      const id = await draft({ author: 'Author Alpha', body: 'A synthetic paragraph.' });
      const page = await open();
      await canvas(page, id);
      await sleep(1000); // the drawing asked for on opening is done
      let hold = true, asked = false, free;
      const held = new Promise((resolve) => { free = resolve; });
      await page.route(`**/admin/drafts/${id}/canvas`, async (route) => {
        if (!hold) return route.continue();
        hold = false;
        const response = await route.fetch();
        asked = route.request().postData().includes('Author Bravo');
        await held;
        await route.fulfill({ response });
      });
      const byline = () => F(page).locator('.article-heading').innerText();
      await page.getByRole('tab', { name: 'Details' }).click();
      await page.locator('#f-author').fill('Author Bravo');
      check('a redraw is asked for the new byline', await until(() => asked));
      await page.locator('#f-author').fill('Author Alpha');
      await sleep(700); // longer than the wait before a redraw
      free();
      await sleep(700);
      check('the held answer does not put the old byline back', (await byline()).includes('Author Alpha') && !(await byline()).includes('Author Bravo'), await byline());
      check('Save keeps the current byline on the page and in the draft', await save(page) && (await byline()).includes('Author Alpha') && row(id).author === 'Author Alpha', await byline());
      await page.locator('#f-author').fill('Author Charlie');
      check('a later change is still drawn', await until(async () => (await byline()).includes('Author Charlie')));
      await page.context().close();
    },
    async markdown() {
      const body = 'A Markdown story with **bold** words.\n\nIts second paragraph.';
      const id = await draft({ body });
      const before = row(id);
      const page = await open();
      await canvas(page, id);
      check('a Markdown story opens as it reads, and is not turned into modules by opening it', await F(page).locator('#article-body p').count() === 2 && (await page.locator('#story-blocks').inputValue()) === '[]');
      await caretIn(page, 0, 'start');
      await save(page);
      check('saving it untouched keeps it Markdown, byte for byte', row(id).story_blocks === before.story_blocks && row(id).body === body);
      await caretIn(page, 1);
      await page.keyboard.type(' More.');
      check('the first change says once that it will be saved in parts', (await page.locator('[data-canvas-saving]').innerText()).includes('saved in parts') && (await page.locator('#story-blocks').inputValue()) !== '[]', await note(page));
      await page.keyboard.press('Control+z');
      check('undo makes it Markdown again', (await page.locator('#story-blocks').inputValue()) === '[]' && await page.locator('#f-body').inputValue() === body);
      await page.keyboard.press('Control+Shift+z');
      await save(page);
      check('saved as modules, and the classic editor edits it', JSON.parse(row(id).story_blocks).length === 1 && row(id).body === `${body} More.`);
      await page.locator('[data-canvas-toggle]').click();
      await page.locator('#module-outline [data-select-module]').first().click();
      check('the classic editor shows it', (await page.locator('[data-module-field=text]').inputValue()) === `${body} More.`);

      const headed = await draft({ body: '## A heading in Markdown\n\nAnd words.' });
      await canvas(page, headed);
      check('Markdown the canvas can’t type into is shown as readers see it, with the classic editor offered', await until(async () => await F(page).locator('#article-body h2', { hasText: 'A heading in Markdown' }).count() === 1) && await F(page).locator('#article-body').getAttribute('contenteditable') === 'false' && (await F(page).locator('#article-body').innerText()).includes('Use the classic editor'));
      const marked = await draft({ body: 'Words first.\n\n{{photo 1}}\n\nWords after.' });
      await addPhotos(marked, 1);
      await canvas(page, marked);
      check('a story with photo lines is shown as readers see it, not typed into, with the reason', await until(async () => await F(page).locator('#article-body figure img').count() === 1) && await F(page).locator('#article-body').getAttribute('contenteditable') === 'false' && (await F(page).locator('#article-body').innerText()).includes('Use the classic editor'));
      await save(page);
      check('and saving it keeps the Markdown', row(marked).story_blocks === '[]' && row(marked).body.includes('{{photo 1}}'));
      await page.context().close();
    },

    async compare() {
      // Without the two parts that are meant to differ: a video is a link only here, and Markdown the canvas can't type
      // into carries its “Edit as text” button.
      const same = (b) => !['m14', 'm17'].includes(b.id);
      const { id } = await richDraft({ keyPoint1: 'A second point' }, same);
      const twin = await richDraft({ keyPoint1: 'A second point' }, same);
      const published = await post(`/api/admin/drafts/${twin.id}/publish`, fd({ version: row(twin.id).updated_at }));
      assert.equal(published.status, 303);
      const slug = db.prepare('SELECT slug FROM drafts WHERE id=?').get(twin.id).slug;
      const page = await open(editor, { viewport: { width: 1600, height: 1000 } });
      await canvas(page, id);
      const measure = (doc) => doc.evaluate(() => {
        const article = document.querySelector('article.article');
        const origin = article.getBoundingClientRect();
        const out = {};
        const add = (name, el) => {
          if (!el) { out[name] = null; return; }
          const r = el.getBoundingClientRect(), s = getComputedStyle(el);
          out[name] = [Math.round(r.left - origin.left), name === 'article' ? 0 : Math.round(r.top - origin.top), Math.round(r.width), name === 'article' ? 0 : Math.round(r.height), s.fontFamily.split(',')[0], s.fontSize, s.lineHeight === 'normal' ? 'normal' : Math.round(parseFloat(s.lineHeight)), s.color, s.fontWeight, s.textAlign];
        };
        add('article', article);
        add('title', article.querySelector('.article-heading h1'));
        add('dek', article.querySelector('.article-heading .dek'));
        add('byline', article.querySelector('.byline'));
        add('keypoints', article.querySelector('.key-points'));
        [...article.querySelector('.prose').querySelectorAll('p, h2, h3, blockquote, ul, li, figure, figure img, .story-section, .story-section-column, .story-factbox, .story-timeline, .story-qa, .story-pullquote, .story-inline-gallery, hr, a.btn')]
          .filter((el) => !el.closest('.cv-empty, [data-edit-as-text]') && !el.matches('.cv-empty'))
          .forEach((el, i) => add(`${i} ${el.tagName} ${el.className}`, el));
        return out;
      });
      await sleep(1200);
      const inside = await frameOf(page);
      await inside.evaluate(() => Promise.all([...document.images].map((i) => { i.loading = 'eager'; return i.decode().catch(() => {}); })));
      await sleep(300);
      check('the browser is told not to translate the canvas, where a translation would be saved as the story', await inside.evaluate(() => document.documentElement.translate === false && document.documentElement.classList.contains('notranslate') && document.getElementById('article-body').translate === false));
      const width = await inside.evaluate(() => innerWidth);
      for (const w of [width, 390]) {
        if (w === 390) { await page.setViewportSize({ width: 390, height: 900 }); await sleep(900); }
        const canvasWidth = await (await frameOf(page)).evaluate(() => innerWidth);
        const reader = await open(editor, { reducedMotion: 'reduce', viewport: { width: canvasWidth, height: 1000 } });
        await reader.goto(`${BASE}/stories/${slug}/`);
        // “Listen to this story” is a reader's control that the editor has no use for; everything else stays.
        await reader.addStyleTag({ content: '[data-listen] { display: none !important; }' });
        await reader.evaluate(() => Promise.all([...document.images].map((i) => { i.loading = 'eager'; return i.decode().catch(() => {}); })));
        const a = await measure(await frameOf(page)), b = await measure(reader);
        const keys = Object.keys(b);
        const differ = keys.filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]) && !(a[k] && b[k] && a[k].every((v, i) => typeof v === 'number' ? Math.abs(v - b[k][i]) <= 2 : v === b[k][i])));
        // The one part shown with an extra button under it (text the canvas can't type into) is the last one.
        check(`at ${canvasWidth}px the canvas matches the story page: ${keys.length} elements by position, size, font and color`, !differ.length && Object.keys(a).length === keys.length && keys.length > 35, differ.slice(0, 8).map((k) => [k, a[k], b[k]]).concat([[Object.keys(a).length, keys.length]]));
        if (shots) { await reader.screenshot({ path: path.join(shots, `public-${canvasWidth}.png`), fullPage: true }); }
        await reader.context().close();
      }
      await page.context().close();
    },

    async opening() {
      // The photos above the text: a layout, a design and an announcement, each against its published twin.
      const page = await open(editor, { viewport: { width: 1600, height: 1000 } });
      for (const [name, extra] of [['Hero + grid layout', { photoLayout: 'heroGrid' }], ['Feature design', { storyDesign: 'feature', dropCap: '1' }], ['announcement with a flyer', { announcementKind: 'announcement' }]]) {
        const make = async () => {
          const id = await draft({ body: 'x'.repeat(10) });
          await addPhotos(id, 3);
          const res = await post(`/api/admin/drafts/${id}/save`, fd({ version: row(id).updated_at, title: 'Synthetic opening story', dek: 'A synthetic summary.', author: 'Synthetic Writer', section: 'news', area: 'conference', date: '2026-12-20', photoLayout: 'one', photoCredit: 'Synthetic Camera', ...extra, storyBlocks: JSON.stringify([{ id: 'one', type: 'text', text: 'A synthetic first paragraph that is long enough to carry a drop capital. '.repeat(3).trim() }]) }));
          assert.equal(res.status, 200, await res.clone().text());
          return id;
        };
        const id = await make(), twin = await make();
        assert.equal((await post(`/api/admin/drafts/${twin}/publish`, fd({ version: row(twin).updated_at }))).status, 303);
        const slug = row(twin).slug;
        await canvas(page, id);
        await sleep(900);
        const inside = await frameOf(page);
        const settle = (f) => f.evaluate(async () => { await Promise.all([...document.images].map((i) => { i.loading = 'eager'; return i.decode().catch(() => {}); })); await document.fonts.ready; });
        await settle(inside);
        const reader = await open(editor, { reducedMotion: 'reduce', viewport: { width: await inside.evaluate(() => innerWidth), height: 1000 } });
        await reader.goto(`${BASE}/stories/${slug}/`);
        await reader.addStyleTag({ content: '[data-listen] { display: none !important; }' });
        await settle(reader);
        const measure = (doc) => doc.evaluate(() => {
          const article = document.querySelector('article.article'), origin = article.getBoundingClientRect();
          return [...article.querySelectorAll('.article-heading h1, .dek, .byline, figure, figure img, figcaption, .announcement-details, .prose p, .gallery img')].map((el) => {
            const r = el.getBoundingClientRect();
            return [el.tagName, Math.round(r.left - origin.left), Math.round(r.top - origin.top), Math.round(r.width), Math.round(r.height), getComputedStyle(el).fontSize];
          });
        });
        const a = await measure(await frameOf(page)), b = await measure(reader);
        const differ = b.filter((row, i) => !a[i] || row.some((v, j) => (typeof v === 'number' ? Math.abs(v - a[i][j]) > 2 : v !== a[i][j])));
        check(`${name}: what is above and around the text matches the story page (${b.length} elements)`, a.length === b.length && b.length > 5 && !differ.length, { canvas: a, page: b });
        await reader.context().close();
      }
      await page.context().close();
    },

    async safety() {
      const id = await draft({ storyBlocks: PARAS });
      const page = await open();
      await canvas(page, id);
      const second = await open(person('Synthetic Other'));
      await canvas(second, id);
      check('the “also editing” notice shows with the canvas open', await until(async () => (await page.locator('#presence-note').innerText()).includes('also editing'), 30_000));
      // Someone else saves first.
      await caretIn(second, 0);
      await second.keyboard.type(' Theirs.');
      await save(second);
      await caretIn(page, 0);
      await page.keyboard.type(' Mine, not to be lost.');
      await page.locator('#save-btn').click();
      check('a version conflict shows the usual message and keeps the text on the page', await until(() => page.locator('#conflict').isVisible()) && (await F(page).locator('#article-body').innerText()).includes('Mine, not to be lost.') && JSON.parse(row(id).story_blocks)[0].text.includes('Theirs.'));
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.locator('[data-copy-unsaved]').click();
      check('“Copy my text” copies what was typed on the canvas', (await page.evaluate(() => navigator.clipboard.readText())).includes('Mine, not to be lost.'));
      let asked = 0;
      second.on('dialog', (d) => { asked++; return d.accept(); });
      await second.close();
      await page.context().close();

      const leaving = person('Synthetic Leaver');
      const signed = await open(leaving);
      let warned = false;
      signed.on('dialog', (d) => { if (d.type() === 'beforeunload') warned = true; return d.accept(); });
      await canvas(signed, id);
      await caretIn(signed, 0);
      await signed.keyboard.type(' Before sign-out.');
      db.prepare('DELETE FROM sessions WHERE id = ?').run(leaving.session);
      await signed.locator('#save-btn').click();
      check('signed out: the usual message, and the text stays', await until(() => signed.locator('#signed-out').isVisible()) && (await F(signed).locator('#article-body').innerText()).includes('Before sign-out.'));
      await signed.close({ runBeforeUnload: true });
      check('leaving with unsaved text warns', await until(async () => warned));
      await signed.context().close();

      // Revisions, preview and Back.
      const restore = await draft({ storyBlocks: [{ id: 'one', type: 'text', text: 'Version one.' }] });
      const p = await open();
      p.on('dialog', (d) => d.accept());
      await canvas(p, restore);
      await caretIn(p, 0);
      await p.keyboard.type(' Version two.');
      await save(p);
      await p.locator('[data-studio-preview]').first().click();
      check('Preview shows what was typed on the canvas', await until(async () => (await p.frameLocator('#preview').locator('body').innerText()).includes('Version one. Version two.')));
      await p.locator('[data-preview-close]').click();
      await p.locator('[data-more=history]').click();
      await until(async () => await p.locator('#draft-revision-choice option').count() > 1);
      await p.locator('#draft-revision-choice').selectOption({ index: 1 });
      await p.locator('#restore-draft-revision').click();
      await p.waitForURL(/revision_restored=1/);
      await ready(p);
      check('restoring a revision shows it on the canvas', await until(async () => (await F(p).locator('#article-body').innerText()).trim() === 'Version one.'));
      await p.goto(`${BASE}/admin`);
      await p.goBack();
      await ready(p);
      await save(p);
      check('Back brings the canvas back with nothing changed', JSON.parse(row(restore).story_blocks)[0].text === 'Version one.' && (await F(p).locator('#article-body').innerText()).trim() === 'Version one.');
      await p.context().close();
    },

    async roles() {
      const own = await draft({ storyBlocks: PARAS }, writer);
      const hidden = await draft({ storyBlocks: PARAS });
      const page = await open(writer);
      page.on('dialog', (d) => d.accept());
      await canvas(page, own);
      check('a Contributor edits their own draft on the canvas', await F(page).locator('#article-body').getAttribute('contenteditable') === 'true');
      await caretIn(page, 0);
      await page.keyboard.type(' By the writer.');
      await save(page);
      check('and saves it', JSON.parse(row(own).story_blocks)[0].text.includes('By the writer.'));
      db.prepare("UPDATE drafts SET review_state='submitted' WHERE id=?").run(own);
      await caretIn(page, 0);
      await page.keyboard.type(' Too late.');
      await page.locator('#save-btn').click();
      check('a review lock that arrives meanwhile is said, and the text stays', await until(() => page.locator('#conflict').isVisible()) && (await page.locator('[data-conflict-text]').innerText()).includes('reviewer') && (await F(page).locator('#article-body').innerText()).includes('Too late.'));
      await page.reload();
      await ready(page);
      check('a submitted draft is shown without editing, with the reason', await F(page).locator('#article-body').getAttribute('contenteditable') === 'false' && await F(page).locator('[data-title]').getAttribute('contenteditable') === null && await page.locator('[data-canvas-bar]').isHidden() && (await page.locator('.editor-studio').innerText()).match(/review/i) !== null && await until(async () => (await F(page).locator('#article-body').innerText()).includes('By the writer.')));

      const form = () => fd({ version: row(hidden).updated_at, title: 'x', body: '' });
      const hiddenAnswer = await post(`/admin/drafts/${hidden}/canvas`, form(), writer);
      const missing = await post('/admin/drafts/999999/canvas', form(), writer);
      check('a Contributor gets 404 for a draft that is not theirs, as for a missing one', hiddenAnswer.status === 404 && missing.status === 404 && (await hiddenAnswer.text()) === (await missing.text()));
      const mixed = await post(`/admin/drafts/${hidden}/canvas`, form(), editor, { 'X-Page-User': String(writer.id) });
      check('a page opened by someone else is refused and told nothing', mixed.status === 409 && !(await mixed.text()).includes('Synthetic canvas'));
      const got = await fetch(`${BASE}/admin/drafts/${hidden}/canvas`, { headers: { Cookie: `__Host-imc_session=${editor.token}` }, redirect: 'manual' });
      check('a GET goes back to the editor', got.status === 303 && got.headers.get('location') === `/admin/drafts/${hidden}`);
      const version = row(hidden).updated_at;
      await post(`/admin/drafts/${hidden}/canvas`, fd({ version, title: 'Only drawn', author: 'x', section: 'news', date: '2026-12-20', body: 'Only drawn', photoLayout: 'one' }));
      check('drawing the page writes nothing', row(hidden).updated_at === version && row(hidden).title === 'Synthetic canvas story');

      const published = await draft({ storyBlocks: PARAS });
      await post(`/api/admin/drafts/${published}/publish`, fd({ version: row(published).updated_at }));
      const e = await open();
      await canvas(e, published);
      check('a published draft is shown without editing', await F(e).locator('#article-body').getAttribute('contenteditable') === 'false' && (await F(e).locator('#article-body').innerText()).includes('Alpha beta gamma.'));
      db.prepare("UPDATE drafts SET story_blocks='[{\"id\":\"n\",\"type\":\"from-the-future\"}]', body='Readers see this body.', status='new' WHERE id=?").run(hidden);
      await e.goto(`${BASE}/admin/drafts/${hidden}`);
      check('modules from a newer version: the existing reason, and the story as readers see it', await e.locator('#modules-newer').isVisible() && await until(async () => (await F(e).locator('article').innerText()).includes('Readers see this body.')) && await F(e).locator('[contenteditable=true]').count() === 0);
      await e.context().close();
      await page.context().close();
    },

    async phone() {
      const { id } = await richDraft();
      const page = await open(editor, { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
      await canvas(page, id);
      await sleep(900);
      const inside = await frameOf(page);
      check('no sideways scrolling at 390px, in the dashboard or the page', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth) && await inside.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      check('every control is at least 44px', await page.locator('#canvas-editor button:visible, [data-canvas-toggle]').evaluateAll((l) => l.filter((b) => b.offsetHeight < 44 || b.offsetWidth < 44).length) === 0);
      check('the floated photo sits between paragraphs at full width', await inside.evaluate(() => getComputedStyle(document.querySelector('.story-module-image')).float === 'none'));
      const unit = F(page).locator('#article-body p[data-unit]').first();
      await unit.tap();
      await page.keyboard.press('Home');
      await page.keyboard.type('Tapped. ');
      check('tapping a sentence and typing works', (await texts(page))[0].includes('Tapped.'));
      await select(page, 0, 'Tapped');
      await sleep(200);
      check('on touch no bar floats over the words and the phone’s own menu; the tools are in the bar above', await F(page).locator('.cv-pop').isHidden() && await page.locator('.cv-bar [data-command=bold]').isVisible() && await page.locator('.cv-bar [data-command=bold]').getAttribute('aria-disabled') === 'false');
      await page.locator('.cv-bar [data-command=bold]').tap();
      check('Bold from the bar keeps the selection', (await texts(page))[0].includes('**Tapped**'), await texts(page));
      const bar = await page.locator('.cv-bar').boundingBox();
      check('the bar is one row that stays at the top', bar.height < 70 && await page.evaluate(() => getComputedStyle(document.querySelector('.cv-bar')).position === 'sticky'), bar);
      await caretIn(page, 4);
      await page.keyboard.type(' still typing');
      await sleep(200);
      const clear = await page.evaluate(() => {
        const f = document.querySelector('iframe.cv-frame'), d = f.contentDocument, r = d.getSelection().getRangeAt(0).getClientRects()[0] ?? d.getSelection().anchorNode.parentElement.getBoundingClientRect();
        const top = f.getBoundingClientRect().top + r.top, bottom = top + r.height;
        const bar = document.querySelector('.cv-bar').getBoundingClientRect(), actions = document.querySelector('.studio-mobile-actions').getBoundingClientRect();
        return { top, bottom, bar: bar.bottom, actions: actions.height ? actions.top : innerHeight };
      });
      check('the line being typed stays between the tool bar and the save bar', clear.top >= clear.bar - 2 && clear.bottom <= clear.actions + 2, clear);
      await page.locator('.cv-bar [data-command=add]').tap();
      const sheet = await page.locator('[data-canvas-menu]').boundingBox();
      check('the + menu is a sheet at the bottom with 44px rows', sheet.y + sheet.height <= 780 && sheet.width <= 390 && await page.locator('[data-canvas-menu] button').evaluateAll((l) => l.every((b) => b.offsetHeight >= 44)), sheet);
      await page.keyboard.press('Escape');
      if (shots) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: path.join(shots, 'canvas-390.png'), fullPage: true });
        await page.locator('[data-canvas-toggle]').tap();
        await page.screenshot({ path: path.join(shots, 'classic-390.png'), fullPage: true });
        await page.locator('[data-canvas-toggle]').tap();
        await ready(page);
      }
      const axe = async (p, width) => {
        if (!process.env.AXE_JS) return;
        const source = fs.readFileSync(process.env.AXE_JS, 'utf8');
        await p.addScriptTag({ content: source });
        const f = await frameOf(p);
        await f.evaluate(source);
        const run = () => window.axe.run(document, { resultTypes: ['violations'], iframes: false }).then((r) => r.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`));
        const inFrame = await f.evaluate(run);
        check(`axe finds nothing in the story page of the canvas at ${width}px`, !inFrame.length, inFrame);
        const canvasOnly = await p.evaluate(() => window.axe.run(document.getElementById('canvas-editor'), { resultTypes: ['violations'], iframes: false }).then((r) => r.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`)));
        check(`axe finds nothing in the canvas controls at ${width}px`, !canvasOnly.length, canvasOnly);
      };
      await axe(page, 390);
      await page.context().close();
      const wide = await open();
      await canvas(wide, id);
      await sleep(900);
      await select(wide, 0, 'Opening');
      await sleep(200);
      await axe(wide, 1280);
      if (shots) {
        await wide.screenshot({ path: path.join(shots, 'canvas-1280.png'), fullPage: true });
        await wide.screenshot({ path: path.join(shots, 'canvas-1280-selection.png') });
        await wide.locator('[data-canvas-toggle]').click();
        await wide.screenshot({ path: path.join(shots, 'classic-1280.png'), fullPage: true });
      }
      await wide.emulateMedia({ reducedMotion: 'reduce' });
      await wide.setViewportSize({ width: 768, height: 1000 });
      if (await wide.locator('#canvas-editor').isHidden()) await wide.locator('[data-canvas-toggle]').click();
      await ready(wide);
      check('768px: no sideways scrolling', await wide.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await wide.context().close();
    },

    async scale() {
      const many = Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, type: i % 10 === 9 ? 'divider' : i % 7 === 3 ? 'heading' : 'text', ...(i % 10 === 9 ? {} : { text: i % 7 === 3 ? `Heading ${i}` : `Paragraph ${i} of a long synthetic story. `.repeat(6).trim(), ...(i % 7 === 3 ? { level: 2 } : {}) }) }));
      const id = await draft({ storyBlocks: many });
      const page = await open();
      const began = Date.now();
      await canvas(page, id);
      await until(async () => await F(page).locator('#article-body > *').count() >= 60);
      const openMs = Date.now() - began;
      await caretIn(page, 20);
      const times = await (await frameOf(page)).evaluate(async () => {
        const times = [];
        for (let i = 0; i < 30; i++) {
          const start = performance.now();
          document.execCommand('insertText', false, i % 6 === 5 ? ' ' : 'a'); // fires the same events as a key press
          times.push(performance.now() - start);
        }
        return times.sort((a, b) => a - b);
      });
      const enterStart = Date.now();
      await page.keyboard.press('Enter');
      const enterMs = Date.now() - enterStart;
      console.log(`  60 modules: opened in ${openMs} ms; typing a character median ${times[15].toFixed(1)} ms, worst ${times[29].toFixed(1)} ms; Enter ${enterMs} ms`);
      check('60 modules open and type at a usable speed (median under 60ms a character, Enter under 600ms)', times[15] < 60 && enterMs < 600 && openMs < 15_000, { openMs, median: times[15], enterMs });
      check('the 30 characters are all there', (await texts(page)).join('\n').includes('aaaaa aaaaa aaaaa aaaaa aaaaa'), (await texts(page))[20]);
      await page.context().close();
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
