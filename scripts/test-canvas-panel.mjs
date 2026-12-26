#!/usr/bin/env node
// The new editor's one side panel and phone view (issue #223): the built server, a real browser, synthetic data only,
// throwaway DATA_DIR.
//   npm run build
//   [PLAYWRIGHT_ROOT=<folder>] [CHROMIUM_PATH=<browser>] [CHROMIUM_NO_SANDBOX=1] [AXE_JS=<axe.min.js>] [PORT=n]
//   [FONTS=<folder with fonts.css and fonts/>] [ONLY=layout,sheet] [SHOTS=<folder>]
//   node scripts/test-canvas-panel.mjs
// Parts: layout fields added problems views kinds phoneview sheet hidden tablet roles closed nojs shots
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
const PORT = Number(process.env.PORT || 4825);
const BASE = `http://localhost:${PORT}`;
const only = (process.env.ONLY || '').split(',').filter(Boolean);
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
if (shots) fs.mkdirSync(shots, { recursive: true });
const fonts = process.env.FONTS ? path.resolve(process.env.FONTS) : '';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-canvas-panel-'));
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
  // ---- this suite's own helpers ----
  const long = (n, from = 0) => Array.from({ length: n }, (_, i) => ['made-up', 'neighbors', 'painted', 'the', 'fellowship', 'hall', 'and', 'shared', 'soup', 'together'][(i + from) % 10]).join(' ') + '.';
  async function story({ photos = 1, fields = {}, blocks: list, who = editor } = {}) {
    const id = await draft({ storyBlocks: [{ id: 'a', type: 'text', text: 'One paragraph to start.' }] }, who);
    const added = await addPhotos(id, photos, who);
    const made = list ? list(added.map((p) => p.id)) : [
      { id: 'a', type: 'text', text: `One ${long(60)}\n\nTwo ${long(60, 3)}` },
      ...(added[0] ? [{ id: 'p', type: 'image', photoId: added[0].id, alt: 'A synthetic picture', placement: 'right' }] : []),
      { id: 'b', type: 'text', text: `Three ${long(50, 5)}\n\nFour ${long(40, 7)}` },
    ];
    const res = await post(`/api/admin/drafts/${id}/save`, fd({ version: row(id).updated_at, title: 'Synthetic panel story', author: 'Synthetic Writer', section: 'news', area: 'conference', date: '2026-12-20', photoLayout: 'one', dek: 'A synthetic summary.', storyBlocks: JSON.stringify(made), ...fields }), who);
    assert.equal(res.status, 200, await res.clone().text());
    return { id, photos: added.map((p) => p.id) };
  }
  const visible = (page, selector) => page.locator(selector).first().isVisible();
  /** The visible controls of the dashboard page, and where each lives. */
  const places = (page) => page.evaluate(() => [...document.querySelectorAll('.editor-studio :is(input, select, textarea, button, summary, a[href])')].filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
    .map((el) => (el.closest('#ed-bar') ? 'header' : el.closest('#ed-sidebar') ? 'panel' : el.closest('#canvas-editor') ? 'story' : el.closest('#ed-dock') ? 'dock' : el.closest('.studio-mobile-actions') ? 'bottom' : 'elsewhere')));
  /** Every named field the draft form would send now. */
  const sent = (page) => page.evaluate(() => [...new FormData(document.getElementById('draft-form'))].map(([k, v]) => `${k}=${typeof v === 'string' ? v : 'file'}`).sort());
  const classic = async (page) => { await page.locator('[data-canvas-toggle]').click(); await sleep(150); };
  const axe = async (page, label) => {
    if (!process.env.AXE_JS) return;
    await page.addScriptTag({ path: process.env.AXE_JS }).catch(async () => { await page.evaluate(fs.readFileSync(process.env.AXE_JS, 'utf8')); });
    const found = await page.evaluate(async () => (await window.axe.run(document, { iframes: false, resultTypes: ['violations'] })).violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`));
    check(`axe: ${label}`, !found.length, found);
  };
  const shape = async (page) => (await blocks(page)).map((b) => `${b.type}${b.placement ? ` ${b.placement}` : ''}`);
  const tab = (page, name) => page.locator(`[data-studio-tab="${name}"]`);
  const shown = (page, name) => page.locator(`[data-studio-panel="${name}"]`);

  const parts = {
    async layout() {
      const { id } = await story();
      const page = await open();
      await page.goto(`${BASE}/admin/drafts/${id}`);
      const before = await sent(page);
      const classicTabs = await page.locator('.ed-tablist [role=tab]:visible').allInnerTexts();
      check('the classic editor has its own tabs, and nothing of the new panel shows', classicTabs.join() === 'Modules,Module,Settings,Publish,History' && await page.locator('.ed-bar-more, .ed-view-back, .ed-sheet-close').filter({ visible: true }).count() === 0, classicTabs);
      const snapshot = () => page.evaluate(() => { const c = document.querySelector('.editor-studio').cloneNode(true); for (const el of c.querySelectorAll('iframe, #canvas-editor, #save-status, [data-mobile-save-status]')) el.remove(); return [...c.querySelectorAll('[id]')].map((el) => `${el.id}<${el.parentElement.id || el.parentElement.className}`).join(); });
      const home = await snapshot();
      await page.locator('[data-canvas-toggle]').click();
      await ready(page);
      const tabs = await page.locator('.ed-tablist [role=tab]:visible').allInnerTexts();
      check('one panel with Photos, Details and Publish', tabs.join() === 'Photos,Details,Publish', tabs);
      const where = await places(page);
      check('only the header, the story and the panel hold controls', !where.includes('elsewhere'), where.filter((w) => w === 'elsewhere').length);
      check('the story starts near the top', (await page.locator('#canvas-editor').boundingBox()).y < 260, await page.locator('#canvas-editor').boundingBox());
      check('the cards are gone from under the story', await page.locator('#story-builder, #ed-details').filter({ visible: true }).count() === 0 && await page.evaluate(() => !!document.querySelector('#studio-panel-pictures #photos')));
      const after = await sent(page);
      check('the form sends the same fields, each once, wherever it is shown', JSON.stringify(after) === JSON.stringify(before), [after.filter((x) => !before.includes(x)), before.filter((x) => !after.includes(x))]);
      check('no id is doubled', await page.evaluate(() => { const ids = [...document.querySelectorAll('[id]')].map((el) => el.id); return ids.filter((x, i) => ids.indexOf(x) !== i); }).then((d) => !d.length));
      await classic(page);
      check('back in the classic editor every part is where it was', await snapshot() === home && await visible(page, '#story-builder') && await visible(page, '#ed-details') && await visible(page, '#photos') && (await page.locator('.ed-tablist [role=tab]:visible').allInnerTexts()).join() === 'Modules,Module,Settings,Publish,History');
      await classic(page);
      await ready(page);
      check('and again to the new one', await visible(page, '#studio-panel-pictures #photos') && (await page.locator('[data-studio-tab="settings"]').innerText()) === 'Details');
      await page.context().close();
    },

    async fields() {
      const { id, photos: [photo] } = await story();
      const page = await open();
      await canvas(page, id);
      await tab(page, 'pictures').click();
      check('Photos: upload, library, order, replace and layout are there', await visible(page, '#studio-panel-pictures #f-upload') && await visible(page, '#studio-panel-pictures #choose-library') && await visible(page, '#studio-panel-pictures .cv-thumb') && await visible(page, '#studio-panel-pictures .ed-photo-move button') && await visible(page, '#studio-panel-pictures details[data-group="photo-layout"] summary'));
      await page.locator(`[data-photo-item="${photo}"] details.ed-photo-more > summary`).click();
      await page.locator(`input[name="photo_${photo}_caption"]`).fill('A made-up caption');
      await page.locator(`input[name="photo_${photo}_alt"]`).fill('A made-up description');
      await page.locator(`[data-zoom-photo="${photo}"][data-zoom-step="0.1"]`).click();
      check('a description clears the thumbnail’s warning', await page.locator(`[data-photo-noalt="${photo}"]`).isHidden());
      await tab(page, 'settings').click();
      for (const [label, selector] of [['type', '[data-type-control]'], ['section', '#f-section'], ['author', '#f-author'], ['church', '#f-church'], ['date', '#f-date']]) check(`Details shows ${label} without another press`, await visible(page, `#studio-panel-settings ${selector}`));
      for (const group of ['keypoints', 'design', 'newsletter']) check(`Details holds ${group}`, await visible(page, `#studio-panel-settings details[data-group="${group}"] > summary`));
      await page.locator('#studio-panel-settings details[data-group="keypoints"] > summary').click();
      await page.locator('input[name="keyPoint0"]').fill('A point typed in the panel');
      await page.locator('#f-author').fill('Another Writer');
      await page.locator('#studio-panel-settings details[data-group="design"] > summary').click();
      await page.locator('input[name="dropCap"][value="1"]').check();
      check('it says there is something to save and saves it all with the one Save', await save(page));
      const saved = row(id);
      const p = db.prepare('SELECT * FROM draft_photos WHERE id=?').get(photo);
      check('caption, description and crop are stored', p.caption === 'A made-up caption' && p.alt === 'A made-up description' && p.zoom === 1.1, p);
      check('key point, author and design are stored', saved.key_points.includes('A point typed in the panel') && saved.author === 'Another Writer' && saved.drop_cap === 1, [saved.key_points, saved.author, saved.drop_cap]);
      // Autosave hears a field that has moved.
      await page.locator('input[name="keyPoint0"]').fill('Autosaved point');
      check('a field in the panel is autosaved', await until(() => row(id).key_points.includes('Autosaved point'), 30000));
      // Switching away and back with unsaved words in a moved field loses nothing.
      await page.locator('#f-church').fill('Sample Church');
      await classic(page);
      check('switching keeps what was typed in the panel', await page.locator('#f-church').inputValue() === 'Sample Church' && await page.locator('input[name="keyPoint0"]').inputValue() === 'Autosaved point');
      await save(page);
      check('and the classic editor saves it', row(id).church === 'Sample Church');
      await page.context().close();
    },

    async added() {
      // A photo added without leaving the page gets its card in the panel, and what is typed on it is sent.
      const { id } = await story({ photos: 1 });
      const page = await open();
      await canvas(page, id);
      await sleep(900);
      const chooser = page.waitForEvent('filechooser');
      await page.locator('[data-tray-choose]').click();
      const file = path.join(scratch, 'second.png'); fs.writeFileSync(file, png(900, 600, 90));
      await (await chooser).setFiles([file]);
      check('the panel’s button adds a photo to the page', await until(async () => await page.locator('[data-photo-item]').count() === 2 && (await blocks(page)).filter((b) => b.type === 'image').length === 2));
      const fresh = db.prepare('SELECT id FROM draft_photos WHERE draft_id=? ORDER BY position DESC').get(id).id;
      await page.locator(`[data-photo-item="${fresh}"] details.ed-photo-more > summary`).click();
      await page.locator(`input[name="photo_${fresh}_caption"]`).fill('Typed on the new card');
      check('its caption is saved', await save(page) && db.prepare('SELECT caption FROM draft_photos WHERE id=?').get(fresh).caption === 'Typed on the new card');
      await page.context().close();
    },

    // The review of the first version (each check here failed without its fix).
    async review() {
      /** Where the focused field really is: in the window, in its panel, and nothing lying over it. */
      const inSight = (page) => page.evaluate(() => {
        const el = document.activeElement, r = el.getBoundingClientRect(), p = el.closest('[data-studio-panel]')?.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { id: el.id, top: Math.round(r.top), bottom: Math.round(r.bottom), window: innerHeight, ok: r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && !!p && r.top >= p.top - 1 && r.bottom <= p.bottom + 1 && (hit === el || el.contains(hit)) };
      });
      const bare = { author: '', date: '' };
      const stories = { story: await story({ fields: bare }), event: await story({ fields: { ...bare, announcementKind: 'event', eventDate: '2027-01-15' } }) };
      for (const [kind, { id }] of Object.entries(stories)) {
        for (const [width, height] of [[1280, 900], [768, 1000], [390, 844]]) {
          for (const view of ['new', 'classic']) {
            const page = await open(editor, { viewport: { width, height } });
            if (view === 'new') await canvas(page, id); else await page.goto(`${BASE}/admin/drafts/${id}`);
            const got = {};
            for (const [field, words] of [['f-author', 'Author is missing'], ['f-date', 'Date is missing']]) {
              await (view === 'new' && width < 1024 ? page.locator('[data-sheet-open="review"]') : tab(page, 'review')).click();
              await page.locator('#studio-panel-review .ed-problems a:visible', { hasText: new RegExp('^' + words + '$') }).click();
              await sleep(400);
              got[field] = await inSight(page);
            }
            check(`${kind}, ${view} editor at ${width}px: the Author and Date links leave their field in sight`, Object.entries(got).every(([field, at]) => at.id === field && at.ok), got);
            await page.context().close();
          }
        }
      }

      // The classic editor's page holds none of the new editor's parts, before it is used and after: a hidden one still
      // counts as a neighbour to its styles (the Save button on a phone moved).
      const clean = await open(editor, { viewport: { width: 390, height: 844 } });
      await clean.goto(`${BASE}/admin/drafts/${stories.story.id}`);
      const extras = () => clean.evaluate(() => [...document.querySelectorAll('.ed-sheet-open, .ed-sheet-close, .ed-view-back, .ed-bar-more, #studio-panel-pictures, #studio-tab-pictures')].map((el) => el.className || el.id));
      const save = () => clean.locator('#mobile-save-btn').evaluate((el) => Math.round(el.getBoundingClientRect().left));
      const at = [await extras(), await save()];
      await clean.locator('[data-canvas-toggle]').click();
      await ready(clean);
      const shown = (await extras()).length;
      await classic(clean);
      const after = [await extras(), await save()];
      check("the classic editor's page holds none of the new editor's parts", !at[0].length && !after[0].length && shown > 5 && at[1] === 12 && after[1] === 12, { at, shown, after });
      await clean.context().close();

      // The photo layout's name, with the layout choices moved to the panel.
      const two = await story({ photos: 2 });
      const page = await open();
      await canvas(page, two.id);
      await tab(page, 'settings').click();
      await page.locator('#f-author').fill('Another Writer');
      const layoutName = () => page.locator('[data-layout-name]').evaluate((el) => el.textContent.trim());
      const inNew = await layoutName();
      await classic(page);
      check('the photo layout keeps its name after a change, in both editors', !!inNew && !!await layoutName(), [inNew, await layoutName()]);
      await page.context().close();

      // A story the page can't change offers no tray to drag from.
      const md = await draft({ body: 'Words.\n\n{{photo 1}}\n\nMore words.' });
      await addPhotos(md, 1);
      const p = await open();
      await canvas(p, md);
      await tab(p, 'pictures').click();
      await sleep(200);
      check('read only on the page: no tray to drag or add from', !await visible(p, '[data-canvas-tray]'));
      await classic(p);
      await p.locator('#f-body').fill('Words.\n\nMore words.');
      await p.locator('[data-canvas-toggle]').click();
      await ready(p);
      await tab(p, 'pictures').click();
      check('and the tray is back once the page can be typed on', await until(() => visible(p, '[data-canvas-tray]'), 3000));
      await p.context().close();

      // Groups opened for the new editor are closed again; a person's own choice stays.
      const groups = (page) => page.evaluate(() => Object.fromEntries(['byline', 'church', 'announcement'].map((n) => [n, document.querySelector(`#studio-panel-settings details[data-group="${n}"]`)?.open ?? null])));
      for (const [label, id] of [['a story', two.id], ['an event', stories.event.id]]) {
        const g = await open();
        await g.goto(`${BASE}/admin/drafts/${id}`);
        const before = await groups(g);
        await canvas(g, id);
        const during = await groups(g);
        await classic(g);
        check(`${label}: groups the new editor opened are as they were afterwards`, JSON.stringify(await groups(g)) === JSON.stringify(before), { before, during, after: await groups(g) });
        await g.context().close();
      }
      const own = await open();
      await canvas(own, two.id);
      await tab(own, 'settings').click();
      const church = own.locator('#studio-panel-settings details[data-group="church"] > summary');
      await church.click();
      await church.click();
      await classic(own);
      check('a group the person closed and opened again stays open', (await groups(own)).church === true, await groups(own));
      await own.context().close();

      // Escape that ends a composition is left to the input method.
      const phone = await open(editor, { viewport: { width: 390, height: 844 } });
      await canvas(phone, two.id);
      await phone.locator('[data-sheet-open="settings"]').click();
      await phone.locator('#f-author').focus();
      const sheetState = () => phone.locator('#ed-sidebar').getAttribute('data-sheet');
      await phone.locator('#f-author').dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true });
      const composing = await sheetState();
      await phone.keyboard.press('Escape');
      check('Escape while composing leaves the sheet; Escape on its own closes it', composing === 'open' && await sheetState() === 'closed', [composing, await sheetState()]);
      await phone.context().close();

      // The new editor calls the tab Details; the classic editor keeps its words.
      const unnamed = await story({ fields: { author: '', announcementKind: 'announcement' } });
      const w = await open();
      let asked = '';
      w.on('dialog', (d) => { asked = d.message(); return d.dismiss(); });
      await canvas(w, unnamed.id);
      const said = () => w.evaluate(() => [document.querySelector('[data-review-author]').textContent, document.querySelector('[data-announcement-group] fieldset > .admin-note').textContent]);
      const first = await said();
      await tab(w, 'settings').click();
      await w.locator('#f-author').fill('X');
      await w.locator('#f-author').fill('');
      const again = await said();
      await w.locator('[name="eventLocation"]').fill('A made-up hall'); // it asks only when something would be cleared
      await w.locator('[data-type-control] .ed-seg-opt', { hasText: 'Story' }).click();
      await classic(w);
      const old = await said();
      check('the new editor names the Details tab', [first, again].every(([author, note]) => author === 'Add an author in Details' && /at the top of Details/.test(note)) && /History\.$/.test(asked), { first, again, asked });
      check('the classic editor keeps its own words', old[0] === 'Add an author in Story settings' && /in Story details/.test(old[1]), old);
      await w.context().close();

      // The buttons under a photo stay inside its card at every panel width, and in the sheet.
      for (const [width, height, side] of [[1280, 900, 280], [1280, 900, 340], [1280, 900, 560], [768, 1000, 0], [390, 844, 0]]) {
        const page = await open(editor, { viewport: { width, height } });
        if (side) await page.addInitScript((w) => localStorage.setItem('imc.storyEditor.layout.v1', JSON.stringify({ sidebarVisible: true, side: 'right', width: w })), side);
        await canvas(page, two.id);
        if (side) await tab(page, 'pictures').click(); else await page.locator('[data-sheet-open="pictures"]').click();
        await sleep(300);
        const got = await page.evaluate(() => {
          const out = [];
          for (const card of document.querySelectorAll('#photos .ed-photo')) {
            const c = card.getBoundingClientRect();
            for (const b of card.querySelectorAll('.ed-photo-move > *')) {
              const r = b.getBoundingClientRect();
              if (!r.width) continue;
              if (r.left < c.left - .5 || r.right > c.right + .5 || r.width < 44 || r.height < 44) out.push([b.textContent.trim(), Math.round(r.left), Math.round(r.right), Math.round(r.width), Math.round(r.height), Math.round(c.left), Math.round(c.right)]);
            }
          }
          return { out, handles: document.querySelectorAll('#photos .ph-handle:not([hidden])').length, panel: Math.round(document.getElementById('ed-sidebar').getBoundingClientRect().width) };
        });
        check(`the buttons under each photo fit their card (${side ? `panel ${side}px` : `sheet at ${width}px`})`, !got.out.length && got.handles === 2 && (!side || got.panel === side), got);
        await page.context().close();
      }
    },

    async problems() {
      const { id, photos: [photo] } = await story({ fields: { author: '', date: '' }, blocks: (ids) => [
        { id: 'a', type: 'text', text: `One ${long(30)}` },
        { id: 'p', type: 'image', photoId: ids[0], alt: '' },
        { id: 'u', type: 'button', text: 'Sign up', url: 'https://example.org/x' },
      ] });
      const page = await open();
      await canvas(page, id);
      // A link with no address can only come from editing: clear it in the part's settings.
      await F(page).locator('[data-island][data-module-id="u"]').focus();
      await page.keyboard.press('Enter');
      await page.locator('[data-module-field=url]').fill('');
      await tab(page, 'review').click();
      const list = page.locator('#studio-panel-review .ed-problems a:visible');
      const texts = await list.allInnerTexts();
      check('the list names what is missing, a photo and a part among them', ['Author is missing', 'Date is missing', '1 photo has no description', 'A button has no link'].every((t) => texts.includes(t)) && texts.filter((t) => /photo/.test(t)).length === 1, texts);
      const focused = () => page.evaluate(() => { const el = document.activeElement; return { id: el.id, name: el.getAttribute('name'), view: el.closest('[data-studio-panel]')?.dataset.studioPanel, field: el.dataset.moduleField, shown: !!el.getClientRects().length }; });
      const press = async (text) => { await tab(page, 'review').click(); await list.filter({ hasText: text }).click(); await sleep(200); return focused(); };
      let at = await press('Author is missing');
      check('Author: Details, the field', at.view === 'settings' && at.id === 'f-author' && at.shown, at);
      // The group it sits in is opened if it was closed.
      await page.locator('#studio-panel-settings details[data-group="byline"] > summary').click();
      at = await press('Date is missing');
      check('Date: its group is opened and the field focused', at.view === 'settings' && at.id === 'f-date' && at.shown, at);
      at = await press('photo has no description');
      check('a photo: Photos, its description', at.view === 'pictures' && at.name === `photo_${photo}_alt` && at.shown, at);
      // With another part chosen, so the link has to choose the right one itself.
      await caretIn(page, 0);
      await until(async () => (await F(page).locator('[data-current]').innerText()).startsWith('One'));
      at = await press('A button has no link');
      check('a part: its settings, the empty field', at.view === 'module' && at.field === 'url' && at.shown, at);
      await page.locator('[data-module-field=url]').fill('https://example.org/y');
      await tab(page, 'review').click().catch(() => {});
      await page.locator('#studio-panel-module .ed-view-back').click().catch(() => {});
      await tab(page, 'review').click();
      check('a problem that is fixed leaves the list', !(await list.allInnerTexts()).includes('A button has no link'), await list.allInnerTexts());
      await tab(page, 'pictures').click();
      await page.locator(`[data-photo-item="${photo}"] details.ed-photo-more`).evaluate((d) => { d.open = true; });
      await page.locator(`input[name="photo_${photo}_alt"]`).fill('Now described');
      await page.locator('#f-title').evaluate((el) => { el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
      await tab(page, 'review').click();
      check('and so does the photo’s', !(await list.allInnerTexts()).some((t) => /description/.test(t)), await list.allInnerTexts());
      await list.filter({ hasText: 'Headline is missing' }).click();
      await sleep(200);
      check('the headline is typed on the page: the link goes there', await page.evaluate(() => document.activeElement.tagName === 'IFRAME') && await (await frameOf(page)).evaluate(() => document.activeElement.hasAttribute('data-title')));
      await page.context().close();
      // Markdown the page can't type into: its problem is put right in the classic text box.
      const md = await draft({ body: 'Words.\n\n{{photo 7}}\n\nMore words.' });
      const p = await open();
      await canvas(p, md);
      await tab(p, 'review').click();
      await p.locator('#studio-panel-review .ed-problems a:visible', { hasText: 'photo marker' }).click();
      await sleep(200);
      check('a marker problem opens the Markdown text box', await p.evaluate(() => document.activeElement.id) === 'f-body' && await visible(p, '#f-body'));
      await p.context().close();
    },

    async views() {
      const { id } = await story();
      db.prepare('UPDATE drafts SET assignee_id=?, due_date=? WHERE id=?').run(editor.id, '2027-01-15', id);
      const page = await open();
      await canvas(page, id);
      check('assignment, due date, notes and assigning are in the header', await visible(page, '#ed-bar #draft-work #notes-link') && await visible(page, '#ed-bar #assign-link') && /Due/.test(await page.locator('#ed-bar #draft-work').innerText()));
      await page.locator('[data-more="history"]').click();
      check('History is one press away', await visible(page, '#studio-panel-history #draft-revision-choice') && await page.locator('[data-studio-tab][aria-selected=true]:visible').count() === 0);
      await page.locator('#studio-panel-history .ed-view-back').click();
      check('and Back returns to the tab', await visible(page, '#studio-panel-pictures'));
      await page.locator('[data-more="modules"]').click();
      check('the layouts, saved layouts and quick access are one press away', await visible(page, '#studio-panel-modules details[data-group="starters"] > summary') && await visible(page, '#studio-panel-modules details[data-group="saved"] > summary') && await visible(page, '#studio-panel-modules details[data-group="more"] > summary'));
      await page.locator('#studio-panel-modules details[data-group="starters"] > summary').click();
      const n = (await blocks(page)).length;
      await page.locator('[data-insert-layout="news"]').click();
      check('a starter layout is added to the story on the page', await until(async () => (await blocks(page)).length > n));
      await page.locator('.cv-bar [data-command=undo]').click();
      await sleep(200);
      check('with the one undo history', (await blocks(page)).length === n);
      // The tabs by keyboard.
      await tab(page, 'pictures').click();
      await page.keyboard.press('ArrowRight');
      check('arrow keys move between the three tabs', await page.evaluate(() => document.activeElement.dataset.studioTab) === 'settings');
      await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
      check('and wrap, never reaching the hidden ones', await page.evaluate(() => document.activeElement.dataset.studioTab) === 'pictures');
      // The bar's Photos button leads to the tab.
      await tab(page, 'settings').click();
      await caretIn(page, 0);
      await page.locator('.cv-bar [data-command=photos]').click();
      check('the Photos button on the bar opens the Photos tab', await visible(page, '#studio-panel-pictures .cv-thumb'));
      // The preview, the layout menu and save are still in the header.
      check('Preview, Save, Publish and the layout menu stay in the header', await visible(page, '#ed-bar [data-studio-preview]') && await visible(page, '#ed-bar #save-btn') && await visible(page, '#ed-bar .ed-publish') && await visible(page, '#ed-layout-button'));
      await page.locator('#ed-bar .ed-publish').click();
      check('Publish opens the Publish tab, publishing nothing', await page.evaluate(() => document.activeElement.closest('#publish-form') !== null) && row(id).status !== 'published');
      check('schedule, reject and the confirm button are there', await visible(page, '#studio-panel-review #publish-form button') && await visible(page, '#studio-panel-review details[data-group="schedule"] > summary') && await visible(page, '#studio-panel-review details[data-group="reject"] > summary') && await visible(page, '#studio-panel-review #review-actions'));
      await axe(page, 'the new editor at 1280px');
      // The panel stays in view and scrolls by itself.
      await tab(page, 'settings').click();
      for (const g of ['design', 'announcement', 'newsletter', 'keypoints']) await page.locator(`#studio-panel-settings details[data-group="${g}"]`).evaluate((d) => { d.open = true; });
      await page.evaluate(() => window.scrollTo(0, 600));
      await sleep(200);
      const bar = await tab(page, 'settings').boundingBox();
      check('the tabs stay in the window while the story scrolls', bar.y >= 0 && bar.y < 120, bar);
      await page.context().close();
    },

    async kinds() {
      const { id } = await story();
      const page = await open();
      await canvas(page, id);
      await tab(page, 'settings').click();
      check('a story shows no event fields', await page.locator('[data-announcement-group]').isHidden());
      await page.locator('[data-type-control] label', { hasText: 'Event' }).click();
      check('choosing Event opens Details at the date', await page.evaluate(() => document.activeElement.id) === 'f-event-date');
      for (const [label, selector] of [['date', '#f-event-date'], ['place', '[name=eventLocation]'], ['video', '[name=announcementVideo]'], ['links', '[name=announcementLink0Url]']]) check(`the ${label} is there to type in`, await visible(page, `#studio-panel-settings ${selector}`));
      check('straight after the type', await page.evaluate(() => document.querySelector('#studio-panel-settings [data-type-control]').nextElementSibling.hasAttribute('data-announcement-group')));
      await page.locator('#f-event-date').fill('2027-03-04');
      await page.locator('[name=eventLocation]').fill('Sample hall');
      await tab(page, 'pictures').click();
      check('Photos says the first one is the flyer', await visible(page, '[data-flyer-note]'));
      check('and it saves', await save(page) && /Sample hall/.test(row(id).announcement));
      // Without the address remembering a tab.
      await page.goto(`${BASE}/admin/drafts/${id}`);
      await ready(page);
      check('an event opens on Details', await visible(page, '#studio-panel-settings #f-event-date'));
      let asked = '';
      page.once('dialog', (d) => { asked = d.message(); d.dismiss(); });
      await page.locator('[data-type-control] label', { hasText: 'Story' }).click();
      await sleep(200);
      check('choosing Story still asks first, and Cancel keeps the event', /event date/.test(asked) && await page.locator('input[name=announcementKind][value=event]').isChecked() && await page.locator('#f-event-date').inputValue() === '2027-03-04', asked);
      page.once('dialog', (d) => d.accept());
      await page.locator('[data-type-control] label', { hasText: 'Story' }).click();
      await sleep(200);
      check('accepted, the fields are cleared and put away', await page.locator('[data-announcement-group]').isHidden() && await page.locator('#f-event-date').inputValue() === '');
      await page.context().close();
    },

    async phoneview() {
      const { id } = await story({ blocks: ([photo]) => [
        { id: 'a', type: 'text', text: `One ${long(20)}` },
        { id: 'p', type: 'image', photoId: photo, alt: 'A synthetic picture', placement: 'right' },
        { id: 'b', type: 'text', text: `Three ${long(20, 5)}` },
      ] });
      const page = await open();
      await canvas(page, id);
      await sleep(900);
      const floated = () => F(page).locator('.story-module-image').evaluate((f) => getComputedStyle(f).float);
      check('wide: the photo stands beside the words', await floated() === 'right');
      await caretIn(page, 1, 'end');
      await page.locator('.ed-phone-toggle').click();
      await sleep(500);
      const width = await (await frameOf(page)).evaluate(() => innerWidth);
      check('phone view is 390px of real layout', width === 390, width);
      check('the story’s own narrow rules apply', await floated() === 'none' && await (await frameOf(page)).evaluate(() => !matchMedia('(min-width: 768px)').matches));
      check('said pressed', await page.locator('.ed-phone-toggle').getAttribute('aria-pressed') === 'true');
      await page.keyboard.type(' Typed in phone view.');
      check('the caret stayed where it was, and typing goes on', (await blocks(page))[2].text.endsWith('Typed in phone view.'), (await blocks(page))[2].text.slice(-60));
      await page.locator('.cv-bar [data-command=undo]').click();
      await sleep(300);
      check('with the same undo', !(await blocks(page))[2].text.includes('Typed in phone view.'));
      // Dragging still works.
      const frame = await page.locator('iframe.cv-frame').boundingBox();
      await F(page).locator('#article-body p[data-unit]').first().evaluate((el) => { const f = window.frameElement; window.parent.scrollTo(0, window.parent.scrollY + f.getBoundingClientRect().top + el.getBoundingClientRect().top - 220); });
      await sleep(200);
      const figure = await F(page).locator('.story-module-image a').boundingBox();
      const top = await F(page).locator('#article-body p[data-unit]').first().boundingBox();
      const order = () => blocks(page).then((l) => l.map((b) => b.id).join());
      const was = await order();
      await page.mouse.move(figure.x + figure.width / 2, figure.y + 20);
      await page.mouse.down();
      await page.mouse.move(frame.x + frame.width / 2, top.y + 4, { steps: 15 });
      await sleep(400);
      await page.mouse.up();
      await sleep(400);
      check('a photo can be dragged in phone view', await order() !== was && (await order()).startsWith('p'), [was, await order()]);
      await page.locator('.ed-phone-toggle').click();
      await sleep(400);
      check('and back to the full width', await (await frameOf(page)).evaluate(() => innerWidth) > 600);
      await page.locator('.ed-phone-toggle').click();
      await classic(page);
      await classic(page);
      await ready(page);
      check('leaving the new editor forgets phone view', await page.locator('.ed-phone-toggle').getAttribute('aria-pressed') === 'false' && await (await frameOf(page)).evaluate(() => innerWidth) > 600);
      await page.context().close();
    },

    async sheet() {
      const { id, photos: [photo] } = await story();
      const page = await open(editor, { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
      await canvas(page, id);
      await sleep(900);
      const sheet = page.locator('#ed-sidebar');
      const opener = (name) => page.locator(`[data-sheet-open="${name}"]`);
      check('on a phone the story shows and the panel is away', await sheet.isHidden() && await visible(page, '#canvas-editor'));
      check('the bottom bar has Photos, Details, Publish and Save, each 44px', (await page.locator('.studio-mobile-actions button:visible').allInnerTexts()).join() === 'Photos,Details,Publish,Save changes' && await page.locator('.studio-mobile-actions button:visible').evaluateAll((l) => l.every((b) => b.offsetHeight >= 44 && b.offsetWidth >= 44)));
      await opener('settings').click();
      check('Details opens as a sheet, the focus on its tab', await sheet.isVisible() && await page.evaluate(() => document.activeElement.dataset.studioTab) === 'settings' && await opener('settings').getAttribute('aria-expanded') === 'true');
      const box = await sheet.boundingBox(), under = await page.locator('.studio-mobile-actions').boundingBox();
      check('it stands above the bottom bar and leaves some of the story in view', box.y > 100 && box.y + box.height <= under.y + 1 && box.x === 0 && box.width === 390, [box, under]);
      await axe(page, 'the sheet at 390px');
      await page.locator('.ed-sheet-close').click();
      check('the Close button puts it away and gives the focus back', await sheet.isHidden() && await page.evaluate(() => document.activeElement.dataset.sheetOpen) === 'settings');
      await page.keyboard.press('Enter');
      check('it opens from the keyboard', await sheet.isVisible());
      await page.keyboard.press('Escape');
      check('Escape puts it away and gives the focus back', await sheet.isHidden() && await page.evaluate(() => document.activeElement.dataset.sheetOpen) === 'settings');
      await opener('pictures').click();
      await opener('pictures').click();
      check('the same button closes it', await sheet.isHidden());
      await opener('pictures').click();
      await opener('review').click();
      check('another button changes the view', await sheet.isVisible() && await visible(page, '#studio-panel-review'));
      // Writing in the story puts the sheet away.
      await F(page).locator('#article-body p[data-unit]').first().tap({ position: { x: 20, y: 10 } });
      await sleep(200);
      check('a tap in the story puts it away, the caret where the finger was', await sheet.isHidden() && await (await frameOf(page)).evaluate(() => document.activeElement.id === 'article-body' && !document.getSelection().anchorNode === false));
      await opener('settings').click();
      await caretIn(page, 0);
      await sleep(150);
      check('the caret going into the story puts it away', await sheet.isHidden());
      // Focus leaving by the keyboard: never a focused control under the sheet.
      await opener('settings').click();
      await page.locator('#ed-bar [data-studio-preview]').focus();
      check('focus moving behind it puts it away', await sheet.isHidden());
      // A problem link on a phone.
      await opener('settings').click();
      await page.locator('#f-author').fill('');
      await opener('review').click();
      await page.locator('#studio-panel-review .ed-problems a:visible', { hasText: 'Author is missing' }).click();
      await sleep(200);
      check('a problem link opens the right view of the sheet at the field', await sheet.isVisible() && await page.evaluate(() => document.activeElement.id) === 'f-author');
      await page.locator('#f-author').fill('Synthetic Writer');
      // The on-screen keyboard: less of the window can be seen.
      await page.evaluate(() => {
        const view = window.visualViewport;
        Object.defineProperty(view, 'height', { configurable: true, get: () => 420 });
        view.dispatchEvent(new Event('resize'));
      });
      await sleep(200);
      const up = await sheet.boundingBox(), field = await page.locator('#f-author').boundingBox();
      check('with the keyboard up the sheet sits above it, the field in view', up.y >= -1 && up.y + up.height <= 421 && field.y >= 0 && field.y + field.height <= 420, [up, field]);
      await page.locator('.ed-sheet-close').click();
      // And the words being typed are brought above the keyboard.
      await caretIn(page, 3);
      await page.keyboard.type(' Above the keyboard.');
      await sleep(400);
      const caret = await (await frameOf(page)).evaluate(() => { const r = document.getSelection().getRangeAt(0).getClientRects()[0]; return { bottom: r.bottom, frame: window.frameElement.getBoundingClientRect().top }; });
      check('the line being typed stays above the keyboard', caret.frame + caret.bottom <= 420, caret);
      await page.evaluate(() => { delete window.visualViewport.height; window.visualViewport.dispatchEvent(new Event('resize')); });
      // Opening the sheet never scrolls the page.
      const y = await page.evaluate(() => scrollY);
      await opener('pictures').tap();
      await sleep(300);
      check('opening it does not move the page', await page.evaluate(() => scrollY) === y, [y, await page.evaluate(() => scrollY)]);
      // Pressing a photo adds it, and the photo is shown rather than left under the sheet.
      const n = (await blocks(page)).filter((b) => b.type === 'image').length;
      await page.locator('#studio-panel-pictures .cv-thumb').first().tap();
      check('a photo pressed in the sheet is added to the story', await until(async () => (await blocks(page)).filter((b) => b.type === 'image').length === n + 1));
      await sleep(300);
      check('and the sheet steps away to show it', await sheet.isHidden());
      // Dragging one out of the sheet: it steps aside while in the hand.
      await page.locator('.cv-bar [data-command=undo]').click();
      await opener('pictures').click();
      const thumb = page.locator('#studio-panel-pictures .cv-thumb').first();
      await thumb.scrollIntoViewIfNeeded();
      const from = await thumb.boundingBox();
      await page.mouse.move(from.x + 30, from.y + 30);
      await page.mouse.down();
      await page.mouse.move(from.x + 30, 150, { steps: 10 });
      await sleep(300);
      check('while a photo is in the hand the sheet is out of the way', await sheet.evaluate((el) => getComputedStyle(el).opacity) === '0');
      await page.mouse.up();
      await sleep(400);
      check('dropped on the page, the photo stays and the sheet is put away', (await blocks(page)).filter((b) => b.type === 'image').length === n + 1 && await sheet.isHidden(), [await shape(page)]);
      // A part's settings from the bar.
      await F(page).locator('[data-island]').first().focus();
      await page.locator('.cv-bar [data-command=settings]').click();
      check('a part’s settings open in the sheet', await sheet.isVisible() && await page.evaluate(() => !!document.activeElement.closest('#module-fields')));
      await page.keyboard.press('Escape');
      check('and Escape returns to what opened them', await sheet.isHidden() && await page.evaluate(() => document.activeElement !== document.body));
      check('no sideways scrolling', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      check('phone view is not offered on a phone', await page.locator('.ed-phone-toggle').isHidden());
      // The floating messages sit above the sheet.
      db.prepare('UPDATE drafts SET updated_at = updated_at + 5 WHERE id=?').run(id);
      await opener('settings').click();
      await page.locator('#f-author').fill('Changed after a colleague');
      check('a conflict is said over the sheet', await until(async () => await page.locator('#conflict').isVisible(), 30000));
      const msg = await page.locator('#conflict').boundingBox(), f = await page.locator('#f-author').boundingBox();
      // WCAG 2.4.11: never entirely hidden.
      check('and the field being typed in is not hidden by it', f.y < msg.y - 1 || f.y + f.height > msg.y + msg.height + 1 || await page.locator('#conflict [data-msg-show]').isVisible(), [msg, f]);
      await page.context().close();
      // Photo actions are form posts: the page comes back to the same place in the sheet.
      const two = await story({ photos: 2 });
      const p = await open(editor, { viewport: { width: 390, height: 780 } });
      await canvas(p, two.id);
      await p.locator('[data-sheet-open="pictures"]').click();
      await p.locator(`[data-photo-item="${two.photos[1]}"] button[value="up:${two.photos[1]}"]`).click();
      await p.waitForURL(/n=photo/);
      await sleep(900);
      check('after moving a photo the sheet is open on Photos, the focus on that photo’s control', await p.locator('#ed-sidebar').isVisible() && await p.evaluate((id) => document.activeElement.closest(`[data-photo-item="${id}"]`) !== null, two.photos[1]), await p.evaluate(() => document.activeElement.outerHTML.slice(0, 120)));
      check('and the order is stored', db.prepare('SELECT id FROM draft_photos WHERE draft_id=? ORDER BY position').all(two.id)[0].id === two.photos[1]);
      await p.context().close();
    },

    async hidden() {
      // A sidebar the person put away stays away when the page opens, and comes back when a view is asked for.
      const { id } = await story();
      const page = await open();
      await canvas(page, id);
      await page.locator('#ed-layout-button').click();
      await page.locator('[data-layout-action="toggle"]').first().click();
      await page.reload();
      await ready(page);
      await sleep(300);
      check('a hidden panel stays hidden after a reload', await page.locator('#ed-sidebar').isHidden() && await visible(page, '#ed-rail button'));
      await page.locator('[data-more="history"]').click();
      check('asking for History brings it back', await visible(page, '#studio-panel-history'));
      await page.context().close();
    },

    async tablet() {
      const { id } = await story();
      const page = await open(editor, { viewport: { width: 768, height: 1000 } });
      await canvas(page, id);
      await sleep(600);
      check('768px: the story, the header and no sideways scrolling', await page.locator('#ed-sidebar').isHidden() && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.locator('[data-sheet-open="pictures"]').click();
      const box = await page.locator('#ed-sidebar').boundingBox();
      check('768px: the sheet is centred above the bar', box.width === 640 && box.x === 64, box);
      await page.keyboard.press('Escape');
      await page.locator('[data-more="history"]').click();
      check('768px: History opens the sheet', await visible(page, '#studio-panel-history #draft-revision-choice'));
      await axe(page, 'the new editor at 768px');
      await page.setViewportSize({ width: 1280, height: 900 });
      await sleep(300);
      check('turned wide, the panel is beside the story', await page.locator('#ed-sidebar').evaluate((el) => getComputedStyle(el).position) === 'sticky');
      await page.context().close();
    },

    async roles() {
      const contributor = writer;
      const mine = await story({ who: contributor });
      let page = await open(contributor);
      await canvas(page, mine.id);
      check('a Contributor has Photos, Details and Publish', (await page.locator('.ed-tablist [role=tab]:visible').allInnerTexts()).join() === 'Photos,Details,Publish');
      check('and no History or publishing controls they lacked', await page.locator('#publish-form, #schedule-form, #reject-form, #review-actions').count() === 0 && await visible(page, '[data-more="history"]'));
      await tab(page, 'review').click();
      check('Publish holds Submit for review and what is missing', await visible(page, '#studio-panel-review #review-card summary'));
      await tab(page, 'settings').click();
      await page.locator('#ed-bar [data-open-review]').click();
      check('the header’s Submit for review goes to it', await page.evaluate(() => document.activeElement.closest('[data-review-confirm]') !== null));
      await classic(page);
      check('in the classic editor the card is back at the top, with no Publish tab', await page.evaluate(() => !document.getElementById('review-card').closest('#ed-sidebar')) && (await page.locator('.ed-tablist [role=tab]:visible').allInnerTexts()).join() === 'Modules,Module,Settings,History');
      await classic(page);
      await ready(page);
      await tab(page, 'review').click();
      await page.locator('#review-card details').evaluate((d) => { d.open = true; });
      await page.locator('#review-card [data-review-action="submit"]').click();
      await page.waitForURL(/n=review_submitted/);
      await sleep(600);
      check('submitted: it says so at the top, in sight, and can be withdrawn', await visible(page, '#draft-read-only') && await visible(page, '#withdraw-form button') && await page.evaluate(() => !document.getElementById('review-card').closest('#ed-sidebar')));
      check('and nothing can be changed', await page.locator('#f-author').isDisabled() && await page.locator('#f-upload').count() === 0 || await page.locator('#f-upload').isDisabled());
      check('the fields in the panel stay locked', await page.evaluate(() => [...document.querySelectorAll('#ed-sidebar input[name^="photo_"], #ed-sidebar [name="keyPoint0"], #ed-sidebar [name="section"]')].every((el) => el.matches(':disabled'))));
      await page.context().close();
      // An editor sends it back: the note is at the top, in sight.
      const version = row(mine.id).updated_at;
      const back = await post(`/api/admin/drafts/${mine.id}/changes`, fd({ version, review_note: 'Please add a made-up date.' }));
      assert.equal(back.status, 303);
      page = await open(contributor, { viewport: { width: 390, height: 800 } });
      await canvas(page, mine.id);
      check('changes requested: the note is at the top of the page', await visible(page, '#review-note') && (await page.locator('#review-note').boundingBox()).y < 800);
      await page.context().close();
      // Section editor: Publish for their section, no Featured.
      const sectional = person('Synthetic Section Editor', 'editor', 'section');
      db.prepare('INSERT INTO user_sections(user_id, section) VALUES (?, ?)').run(sectional.id, 'news');
      const theirs = await story();
      page = await open(sectional);
      await canvas(page, theirs.id);
      await tab(page, 'settings').click();
      check('a section editor has no Featured, and the section note', await page.locator('[name=featured]').count() === 0 && await visible(page, '#section-editor-hint'));
      await tab(page, 'review').click();
      check('and publishes in their section', await visible(page, '#publish-form button'));
      await page.context().close();
      // Administrator: the corrections link for a story with one.
      const admin = person('Synthetic Administrator', 'admin');
      const published = await story();
      const made = await post(`/api/admin/drafts/${published.id}/publish`, fd({ version: row(published.id).updated_at }), admin);
      assert.equal(made.status, 303);
      await post('/api/admin/stories/edit', fd({ slug: row(published.id).slug }), admin);
      const reopened = db.prepare("SELECT id FROM drafts WHERE slug=? AND status IN ('new','in_review') ORDER BY id DESC").get(row(published.id).slug) ?? { id: published.id };
      db.prepare('INSERT INTO story_corrections(story_id, text, date, created_at) SELECT id, ?, ?, ? FROM stories WHERE slug=?').run('A made-up correction.', '2026-12-21', Date.now(), row(published.id).slug);
      page = await open(admin);
      await canvas(page, reopened.id);
      await tab(page, 'review').click();
      check('a live story: the note choice and, for an administrator, its corrections are in Publish', await visible(page, '#studio-panel-review #publish-note') && await visible(page, '#studio-panel-review #corrections-link a'), await page.locator('#studio-panel-review').innerText().catch(() => ''));
      await page.context().close();
    },

    async closed() {
      const { id } = await story();
      await post(`/api/admin/drafts/${id}/reject`, fd({ version: row(id).updated_at, note: 'Not this one.' }));
      let page = await open();
      await canvas(page, id);
      check('rejected: Restore is at the top, and the panel holds locked photos and details', await visible(page, '#restore-form button') && (await page.locator('.ed-tablist [role=tab]:visible').allInnerTexts()).join() === 'Photos,Details');
      await page.context().close();
      const due = await story();
      const when = '2027-02-02T10:00';
      assert.equal((await post(`/api/admin/drafts/${due.id}/schedule`, fd({ version: row(due.id).updated_at, publish_at: when }))).status, 303);
      page = await open();
      await canvas(page, due.id);
      await tab(page, 'review').click();
      check('scheduled: the time and Unschedule are in Publish', await visible(page, '#studio-panel-review #scheduled-for') && await visible(page, '#studio-panel-review #unschedule-form button'));
      await page.context().close();
      page = await open(writer);
      const locked = await story({ who: writer });
      db.prepare('UPDATE drafts SET publish_at=?, publish_at_by=? WHERE id=?').run(Date.parse(when), editor.id, locked.id);
      await canvas(page, locked.id);
      check('scheduled, for its writer: said at the top', await visible(page, '#draft-read-only'));
      await page.context().close();
    },

    async nojs() {
      const { id } = await story();
      const page = await open(editor, { javaScriptEnabled: false });
      await page.goto(`${BASE}/admin/drafts/${id}`);
      check('without JavaScript the page is the classic one, with nothing of the new panel', await visible(page, '#ed-details') && await visible(page, '#photos') && await page.locator('#studio-panel-pictures, .ed-bar-more, .ed-sheet-open, .ed-sheet-close').count() === 0 && await page.locator('#canvas-editor').isHidden());
      const own = await page.evaluate(() => [...document.getElementById('draft-form').elements].map((el) => el.name).filter(Boolean));
      check('and its fields all belong to the one form', ['title', 'dek', 'keyPoint0', 'photoLayout', 'section', 'author'].every((n) => own.includes(n)), own);
      await page.context().close();
    },

    async shots() {
      if (!shots) return;
      const made = await story({ photos: 2, fields: { title: 'Sample church members paint the fellowship hall together', dek: 'Neighbors joined a made-up congregation for an afternoon of paint, soup and planning.', 'keyPoint0': 'The hall was painted in one afternoon.' }, blocks: ([a]) => [
        { id: 'a', type: 'text', text: 'Members and neighbors of a made-up congregation spent Sunday afternoon painting the fellowship hall, sharing a meal and planning a winter coat drive.' },
        { id: 'p', type: 'image', photoId: a, alt: 'A synthetic picture', placement: 'right' },
        { id: 'b', type: 'text', text: `The second paragraph keeps the sample story going. ${long(50)}\n\nEverything on this page is ordinary text. ${long(30, 4)}` },
        { id: 'h', type: 'heading', level: 2, text: 'What happens next' },
        { id: 'c', type: 'text', text: 'The sample volunteers plan to finish the trim next week.' },
      ] });
      for (const [width, height] of [[1280, 900], [768, 1000], [390, 844]]) {
        const page = await open(editor, { viewport: { width, height } });
        await page.goto(`${BASE}/admin/drafts/${made.id}`);
        await sleep(700);
        await page.screenshot({ path: path.join(shots, `classic-${width}.png`) });
        await canvas(page, made.id);
        await sleep(1500);
        await page.evaluate(() => scrollTo(0, 0));
        await sleep(200);
        await page.screenshot({ path: path.join(shots, `panel-${width}.png`) });
        if (width < 1024) {
          await page.locator('[data-sheet-open="settings"]').click();
          await sleep(300);
          await page.screenshot({ path: path.join(shots, `sheet-${width}.png`) });
          await page.keyboard.press('Escape');
        } else {
          for (const view of ['settings', 'review']) { await tab(page, view).click(); await sleep(300); await page.screenshot({ path: path.join(shots, `tab-${view}-${width}.png`) }); }
          await page.locator('.ed-phone-toggle').click();
          await tab(page, 'pictures').click();
          await sleep(800);
          await page.screenshot({ path: path.join(shots, `phone-view-${width}.png`) });
        }
        await classic(page);
        await page.context().close();
      }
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
