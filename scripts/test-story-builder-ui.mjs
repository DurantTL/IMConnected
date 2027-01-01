#!/usr/bin/env node
// Browser integration of the built editor. Synthetic local data only; no credentials or external services.
// npm run build
// [PLAYWRIGHT_ROOT=<folder>] [CHROMIUM_PATH=<browser>] [CHROMIUM_NO_SANDBOX=1] [AXE_JS=<axe.min.js>] node scripts/test-story-builder-ui.mjs
import assert from 'node:assert/strict';
import { normalizeStoryBlocks, storyBlocksToMarkdown } from '../src/lib/story-blocks.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { deflateSync } from 'node:zlib';
import { previewAnswer } from './preview-answer.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Playwright is not a dependency of this repo. PLAYWRIGHT_ROOT (a folder whose node_modules has it) overrides the normal resolution.
const playwrightRequire = process.env.PLAYWRIGHT_ROOT ? createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json')) : createRequire(import.meta.url);
const { chromium } = (() => {
  for (const spec of ['playwright', '/opt/node22/lib/node_modules/playwright']) { try { return playwrightRequire(spec); } catch { /* try the next */ } }
  throw new Error('Playwright was not found. Install it or set PLAYWRIGHT_ROOT to a folder whose node_modules has it.');
})();
// CHROMIUM_PATH picks a browser; CHROMIUM_NO_SANDBOX=1 adds --no-sandbox (needed only when running as root, e.g. in a container).
const launchOptions = () => ({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
const PORT = Number(process.env.PORT || 4791);
const BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-builder-ui-'));
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
if (shots) fs.mkdirSync(shots, { recursive: true });
const serverLog = [];
let browser;
let db;
let checks = 0;
const openContent = async (pg) => { const current = pg.locator('#module-outline [data-select-module][aria-current=true]'); if (await current.count() && await current.first().isEnabled()) await current.first().click(); else await pg.locator('#story-builder').scrollIntoViewIfNeeded(); };
// Opens the Photos card and every photo's details (caption, description, crop and replace sit in a per-photo disclosure, issue #150).
// Clicks every collapsed summary a locator matches, waiting for each to report itself open (aria-expanded follows the toggle event, a moment after the click).
const expandAll = async (locator) => { while (await locator.count()) { const handle = await locator.first().elementHandle(); await handle.click(); await handle.evaluate((el) => new Promise((resolve) => { const wait = () => el.getAttribute('aria-expanded') === 'true' ? resolve() : requestAnimationFrame(wait); wait(); })); } };
const scrollSettled = (pg) => pg.evaluate(() => new Promise((resolve) => { let last = -1, still = 0; const tick = () => { if (scrollY === last) still++; else { still = 0; last = scrollY; } if (still >= 6) resolve(); else requestAnimationFrame(tick); }; tick(); }));
const openPhotos = async (pg) => {
  const card = pg.locator('#photos [data-card-toggle]');
  if (await card.getAttribute('aria-expanded') === 'false') await card.click();
  await pg.locator('#photos').scrollIntoViewIfNeeded();
  await expandAll(pg.locator('.ed-photo-more > summary[aria-expanded=false]'));
};
const openTabRaw = (pg, name) => pg.locator(`[data-studio-tab=${name}]`).click();
// Opens a sidebar tab and every collapsed group in it, so tests that use a field need not know which group holds it (issue #150).
const openTab = async (pg, name) => {
  await openTabRaw(pg, name);
  await expandAll(pg.locator(`[data-studio-panel=${name}] details[data-group] > summary[aria-expanded=false]:visible`));
};
// The library and the starter layouts sit in collapsible groups (issue #150); open the one that holds a control before using it.
const openGroupOf = async (pg, selector) => { const summary = pg.locator(`details[data-group]:has(${selector}) > summary`).first(); if (await summary.getAttribute('aria-expanded') === 'false') await summary.click(); };
const addModule = async (pg, type) => { await pg.locator('[data-studio-tab=modules]').click(); await openGroupOf(pg, `[data-add-module="${type}"]`); await pg.locator(`[data-add-module="${type}"]`).click(); };
const insertLayout = async (pg, layout) => { await pg.locator('[data-studio-tab=modules]').click(); await openGroupOf(pg, `[data-insert-layout="${layout}"]`); await pg.locator(`[data-insert-layout="${layout}"]`).click(); };
const splitModules = async (pg) => { await pg.locator('[data-studio-tab=modules]').click(); await pg.locator('#use-modules').click(); };
const openPreview = (pg) => pg.locator('[data-studio-preview]').first().click();
const closePreview = (pg) => pg.locator('[data-preview-close]').click();
// The preview is drawn when it is opened (issue #347): open it, wait for the drawing, and close it again.
const redraw = async (pg) => { await openPreview(pg); await pg.waitForFunction(() => document.getElementById('ed-preview-status').textContent === ''); await closePreview(pg); };
const check = (label, condition) => { assert.ok(condition, label); checks++; console.log(`PASS ${label}`); };
const server = spawn(process.execPath, ['dist/server/entry.mjs'], {
  cwd: ROOT,
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE,
    AUTH_SECRET: 'synthetic-story-builder-auth-' + 'x'.repeat(32), RESEND_API_KEY: '',
    GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '',
    PUBLISH_TOKEN: '', AGENT_API_TOKEN: '', TURNSTILE_SECRET_KEY: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', (data) => serverLog.push(String(data)));
server.stderr.on('data', (data) => serverLog.push(String(data)));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error(`Built server exited: ${serverLog.join('')}`);
    try { const response = await fetch(BASE + '/admin/login'); if (response.status === 200) { ready = true; break; } } catch {}
    await sleep(100);
  }
  check('built server starts with an isolated migrated database', ready);
  db = new DatabaseSync(path.join(scratch, 'imconnected.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  const now = Date.now();
  const userId = Number(db.prepare("INSERT INTO users(email,name,role,status,created_at,updated_at, access) VALUES ('builder-synthetic@example.invalid','Synthetic Editor','editor','active',?,?, 'full')").run(now, now).lastInsertRowid);
  const token = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)').run(createHash('sha256').update(token).digest('hex'), userId, now, now, now + 3600_000);
  const post = (url, form) => fetch(BASE + url, { method: 'POST', headers: { Origin: BASE, Cookie: `__Host-imc_session=${token}` }, body: form, redirect: 'manual' });
  const created = await post('/api/admin/drafts/new', new FormData());
  const draftPath = created.headers.get('location');
  check('new draft is created through the authenticated API', created.status === 303 && /^\/admin\/drafts\/\d+$/.test(draftPath || ''));
  const id = Number(draftPath.split('/').pop());
  const draft = () => db.prepare('SELECT * FROM drafts WHERE id=?').get(id);
  const legacy = 'This is synthetic Markdown preserved when the story moves into modules. **Existing formatting** remains editable and searchable.';
  const initial = new FormData();
  for (const [name, value] of Object.entries({ version: draft().updated_at, title: 'Synthetic modular editor integration', author: 'Synthetic Editor', section: 'news', area: 'conference', date: new Date().toISOString().slice(0, 10), body: legacy, photoLayout: 'one', photoCredit: 'Synthetic Photographer' })) initial.set(name, String(value));
  const initialResponse = await post(`/api/admin/drafts/${id}/save`, initial);
  check('legacy Markdown is saved through the real draft endpoint', initialResponse.status === 200 && (await initialResponse.json()).ok);
  // A synthetic landscape fixture makes the focal-point interaction visible without real people or photos.
  const crcTable = Array.from({ length: 256 }, (_, value) => { for (let i = 0; i < 8; i++) value = value & 1 ? 0xedb88320 ^ value >>> 1 : value >>> 1; return value >>> 0; });
  const chunk = (type, bytes) => {
    const data = Buffer.concat([Buffer.from(type), bytes]); let crc = 0xffffffff;
    for (const byte of data) crc = crcTable[(crc ^ byte) & 255] ^ crc >>> 8;
    const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length); const checksum = Buffer.alloc(4); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([size, data, checksum]);
  };
  const width = 640, height = 400, pixels = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = y * (width * 3 + 1) + x * 3 + 1;
    let color = [160 + Math.round(y / 12), 209 + Math.round(y / 24), 212];
    if ((x - 175) ** 2 + (y - 116) ** 2 < 47 ** 2) color = [224, 164, 78];
    if (y > 260 - 60 * Math.sin(x / 120)) color = [49, 112, 116];
    if (y > 340 - 65 * Math.cos(x / 180)) color = [19, 65, 78];
    pixels[at] = color[0]; pixels[at + 1] = color[1]; pixels[at + 2] = color[2];
  }
  const dimensions = Buffer.alloc(13); dimensions.writeUInt32BE(width); dimensions.writeUInt32BE(height, 4); dimensions[8] = 8; dimensions[9] = 2;
  const png = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', dimensions), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
  const upload = new FormData(); upload.set('version', String(draft().updated_at)); upload.set('op', 'upload'); upload.set('photos', new Blob([png], { type: 'image/png' }), 'synthetic.png');
  const uploaded = await post(`/api/admin/drafts/${id}/photos`, upload);
  const photo = db.prepare('SELECT * FROM draft_photos WHERE draft_id=?').get(id);
  check('a synthetic photo is uploaded through the real photo endpoint', uploaded.status === 303 && !!photo);

  browser = await chromium.launch(launchOptions());
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  // Secure cookies are accepted for localhost by Chromium, matching the application's local development contract.
  await context.addCookies([{ name: '__Host-imc_session', value: token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
  await context.route('**/*', (route) => { const url = new URL(route.request().url());
    if (['www.youtube-nocookie.com', 'player.vimeo.com'].includes(url.hostname)) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en"><head><title>Synthetic player</title><style>body{margin:0;display:grid;place-items:center;min-height:100vh;background:#18242c;color:#e9f3f5;font:16px Arial,sans-serif;text-align:center}</style></head><body><main>Local mock video player</main></body></html>' });
    return url.origin === BASE || url.protocol === 'data:' || url.protocol === 'about:' ? route.continue() : route.abort(); });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  page.on('dialog', (dialog) => dialog.accept());
  const emptyCreated = await post('/api/admin/drafts/new', new FormData());
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(BASE + emptyCreated.headers.get('location'));
  await page.locator('#module-fields').waitFor({ state: 'visible' });
  check('new empty stories show a writing prompt and paragraph placeholder', await page.locator('#module-start-writing').isVisible() && await page.locator('[data-module-field="text"]').getAttribute('placeholder') === 'Start writing your story here…');
  const emptyId = Number(/\/drafts\/(\d+)/.exec(emptyCreated.headers.get('location'))[1]);
  const emptyBefore = db.prepare('SELECT status, updated_at, updated_by FROM drafts WHERE id=?').get(emptyId);
  check('opening an empty phone story does not focus a text field or summon the keyboard', await page.evaluate(() => !document.activeElement.matches('input,textarea,[contenteditable=true]')));
  if (shots) {
    await page.locator('#module-start-writing').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, 'story-empty-mobile.png') });
  }
  await page.waitForTimeout(21500); // longer than the 20-second autosave timer
  const emptyAfter = db.prepare('SELECT status, updated_at, updated_by FROM drafts WHERE id=?').get(emptyId);
  check('merely opening an empty draft does not autosave it (no new version, no editor recorded, no status change)', JSON.stringify(emptyAfter) === JSON.stringify(emptyBefore), JSON.stringify([emptyBefore, emptyAfter]));
  await page.getByRole('button', { name: 'Start writing', exact: true }).click();
  check('Start writing explicitly focuses the paragraph field', await page.locator('[data-module-field="text"]').evaluate((field) => field === document.activeElement));
  await page.getByRole('button', { name: 'Delete module', exact: true }).click();
  check('deleting the last module focuses the visible Add paragraph action', await page.locator('[data-add-module="text"]').evaluate((button) => button === document.activeElement));
  await page.locator('#blocks-undo').click();
  check('undoing the final deletion restores focus to the restored module', await page.locator('[data-select-module]').evaluate((button) => button === document.activeElement));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(BASE + draftPath);
  const blocks = () => page.locator('#story-blocks').inputValue().then(JSON.parse);
  const selectedHasFocus = () => page.evaluate(() => document.activeElement.matches('[data-select-module][aria-pressed="true"]'));
  check('existing Markdown stays in Markdown mode until the editor chooses modules', (await blocks()).length === 0 && await page.locator('#markdown-workspace').isVisible() && await page.locator('#f-body').inputValue() === legacy);
  await splitModules(page);
  check('enabling modules preserves the complete legacy Markdown', (await blocks())[0].text === legacy);
  await addModule(page, 'heading');
  await page.locator('[data-module-field="text"]').fill('A synthetic heading');
  const layoutBefore = await blocks();
  await openTab(page, 'modules');
  await page.locator('#module-library-search').fill('HEADING');
  check('library search is labelled, case-insensitive and reports its count', await page.getByLabel('Find a module').inputValue() === 'HEADING' && await page.locator('[data-add-module]:visible').count() === 1 && await page.locator('#module-library-results').textContent() === '1 module found');
  await page.locator('#module-library-search').fill('no-such-module');
  check('library no-results state has a visible recovery action', await page.locator('#module-library-empty').isVisible() && await page.locator('[data-add-module]:visible').count() === 0 && await page.locator('#module-library-reset').isVisible());
  await page.locator('#module-library-reset').click();
  check('clearing library search restores the same sixteen module controls without changing content', await page.locator('[data-add-module]:not([hidden])').count() === 16 && await page.locator('details[data-library-group]:not([hidden])').count() === 4 && await page.locator('#module-library-search').inputValue() === '' && JSON.stringify(await blocks()) === JSON.stringify(layoutBefore));
  for (const layout of ['news', 'recap', 'announcement']) {
    await page.getByRole('button', { name: /^1\. Paragraph/ }).click();
    const before = await blocks();
    await insertLayout(page, layout);
    const inserted = await blocks();
    check(`${layout} starter inserts four unique modules after selection and preserves both existing modules`, inserted.length === before.length + 4 && inserted[0].id === before[0].id && inserted[5].id === before[1].id && new Set(inserted.map((block) => block.id)).size === inserted.length && inserted.slice(1, 5).every((block) => !before.some((old) => old.id === block.id)) && inserted.every((block) => !['button', 'image'].includes(block.type)) && JSON.stringify(inserted[0]) === JSON.stringify(before[0]) && JSON.stringify(inserted[5]) === JSON.stringify(before[1]));
    await page.locator('#blocks-undo').click();
    check(`${layout} starter is one atomic undo change`, JSON.stringify(await blocks()) === JSON.stringify(before));
    await page.locator('#blocks-redo').click();
    check(`${layout} starter redo restores its stable IDs`, JSON.stringify(await blocks()) === JSON.stringify(inserted));
    await page.locator('#blocks-undo').click();
  }
  for (let i = 0; i < 14; i++) await insertLayout(page, 'news');
  check('starter layouts can fill the story up to 58 modules', (await blocks()).length === 58);
  const beforeLimit = await blocks();
  await insertLayout(page, 'news');
  check('a starter that would exceed 60 modules makes no partial change', JSON.stringify(await blocks()) === JSON.stringify(beforeLimit) && (await page.locator('#module-status').textContent()).includes('No modules were added'));
  await addModule(page, 'divider');
  await addModule(page, 'divider');
  const atLimit = await blocks();
  await insertLayout(page, 'announcement');
  check('starter insertion at the 60-module limit preserves every existing ID', atLimit.length === 60 && JSON.stringify(await blocks()) === JSON.stringify(atLimit));
  for (let i = 0; i < 16; i++) await page.locator('#blocks-undo').click();
  check('rejected starters do not consume undo history', JSON.stringify(await blocks()) === JSON.stringify(layoutBefore));
  const paneBoxes = await Promise.all(['.ed-canvas', '.ed-sidebar'].map((selector) => page.locator(selector).boundingBox()));
  check('1440px editor places the wide canvas left and the one sidebar (340px) right, with no persistent preview column', paneBoxes.every(Boolean) && paneBoxes[0].x + paneBoxes[0].width <= paneBoxes[1].x + 1 && Math.abs(paneBoxes[1].width - 340) < 2 && paneBoxes[0].width > paneBoxes[1].width * 1.5 && await page.locator('.ed-preview-card').count() === 0 && !(await page.locator('#ed-preview-dialog').evaluate((dialog) => dialog.open)));

  await page.getByRole('button', { name: /^1\. Paragraph/ }).focus();
  await page.keyboard.press('Enter');
  check('Enter selects a module and restores actual focus after rendering', await selectedHasFocus());
  const labelMismatch = await page.evaluate(() => [...document.querySelectorAll('#module-outline button')].filter((b) => {
    const label = b.getAttribute('aria-label');
    if (label === null) return false; // no aria-label: the visible text is the name
    const visible = [...b.childNodes].filter((n) => !(n.nodeType === 1 && n.getAttribute('aria-hidden') === 'true')).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim().toLowerCase();
    return !label.trim().toLowerCase().startsWith(visible);
  }).map((b) => b.outerHTML.slice(0, 80)));
  check('outline buttons\' accessible names start with their visible text (WCAG 2.5.3)', labelMismatch.length === 0, labelMismatch.join(' | '));
  await page.keyboard.press('Tab');
  check('Tab continues from the selected module to its next available action', await page.getByRole('button', { name: 'Move down, module 1', exact: true }).evaluate((button) => button === document.activeElement));
  await page.keyboard.press('Shift+Tab');
  check('Shift+Tab returns to the selected module', await selectedHasFocus());
  await page.getByRole('button', { name: /^2\. Heading/ }).focus();
  await page.keyboard.press('Space');
  check('Space selects the heading and keeps actual focus on it', await selectedHasFocus() && await page.locator('#module-title').textContent() === 'Heading settings');
  await page.getByRole('button', { name: /^1\. Paragraph/ }).click();
  check('pointer selection keeps focus on the selected outline button', await selectedHasFocus());
  await page.getByRole('button', { name: 'Move up, module 2', exact: true }).click();
  check('accessible Move controls reorder actual module state', (await blocks())[0].type === 'heading');
  await page.getByRole('button', { name: 'Duplicate module', exact: true }).click();
  check('duplicate creates a distinct stable module ID', (await blocks()).length === 3 && new Set((await blocks()).map((b) => b.id)).size === 3);
  check('duplicate focuses the new module outline button', await selectedHasFocus());
  await page.locator('#blocks-undo').click();
  check('Undo restores the module list', (await blocks()).length === 2);
  check('Undo restores focus to the previous selection', await selectedHasFocus());
  await page.locator('#blocks-redo').click();
  check('Redo restores the duplicated module', (await blocks()).length === 3);
  check('Redo focuses the restored duplicate', await selectedHasFocus());
  await page.getByRole('button', { name: 'Delete module', exact: true }).click();
  check('deleting a module focuses its remaining neighbour', (await blocks()).length === 2 && await selectedHasFocus());
  await page.locator('#blocks-undo').click();
  await page.locator('#blocks-undo').click();
  await addModule(page, 'list');
  await page.locator('[data-module-field="items"]').fill('First synthetic item\nSecond synthetic item');
  await addModule(page, 'button');
  await page.locator('[data-module-field="label"]').fill('Synthetic details');
  await page.locator('[data-module-field="url"]').fill('https://example.invalid/synthetic-details');
  await addModule(page, 'image');
  await page.locator('[data-module-field="photoId"]').selectOption('');
  await page.locator('[data-module-field="photoId"]').selectOption(String(photo.id));
  check('changing the image preserves focus on the recreated photo selector', await page.locator('[data-module-field="photoId"]').evaluate((select) => select === document.activeElement));
  await page.locator('[data-module-field="alt"]').fill('Synthetic image used only in this test');
  await addModule(page, 'quote');
  await page.locator('[data-module-field="text"]').fill('A synthetic quoted statement.');
  await addModule(page, 'divider');
  const expected = await blocks();
  check('all seven supported module types are represented', new Set(expected.map((b) => b.type)).size === 7);
  // a hidden invalid address must not block Save silently: the field is plain text and the server explains the problem
  const buttonModule = expected.find((b) => b.type === 'button');
  await page.locator(`[data-select-module="${buttonModule.id}"]`).click();
  check('the button address field is a plain text field (a type=url field would block Save without a word)', await page.locator('[data-module-field="url"]').getAttribute('type') === 'text');
  await page.locator('[data-module-field="url"]').fill('not an address');
  await page.locator('[data-select-module]').first().click();
  const badSave = page.waitForResponse((response) => response.url() === BASE + `/api/admin/drafts/${id}/save` && response.request().method() === 'POST');
  await page.locator('#save-btn').click();
  const badSaved = await badSave;
  check('Save with an invalid address in a hidden module answers with a clear message', badSaved.status() === 400 && /Button links/.test((await badSaved.json()).error) && /Button links/.test(await page.locator('#save-status').textContent()));
  await page.locator(`[data-select-module="${buttonModule.id}"]`).click();
  await page.locator('[data-module-field="url"]').fill(buttonModule.url);

  await openPhotos(page);
  await page.locator('.sb-focus-settings').evaluate((details) => { details.open = true; });
  const focal = page.locator(`[data-focal="${photo.id}"]`);
  await focal.scrollIntoViewIfNeeded();
  await scrollSettled(page); // the page scrolls smoothly; measure only once it has stopped
  const box = await focal.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, 'focal control is visible');
  await page.mouse.move(box.x + box.width * .25, box.y + box.height * .75);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .30, box.y + box.height * .70, { steps: 3 });
  await page.mouse.up();
  await focal.press('ArrowRight');
  await focal.press('Shift+ArrowUp');
  let x = Number(await page.locator(`[name="photo_${photo.id}_focalX"]`).inputValue());
  let y = Number(await page.locator(`[name="photo_${photo.id}_focalY"]`).inputValue());
  check('pointer dragging and arrow-key focal adjustments update bounded values', Math.abs(x - 31) <= 1 && Math.abs(y - 60) <= 1);
  const zoom = page.getByRole('slider', { name: 'Photo 1 zoom', exact: true });
  await zoom.fill('2');
  await page.getByRole('button', { name: 'Zoom photo 1 in', exact: true }).click();
  check('zoom slider and buttons update the crop and accessible percentage', await zoom.inputValue() === '2.1' && await zoom.getAttribute('aria-valuetext') === '210 percent' && await page.locator(`[data-focus-preview="${photo.id}"]`).evaluate((image) => image.style.scale) === '2.1');
  await page.getByRole('button', { name: 'Reset crop', exact: true }).click();
  check('Reset crop restores the complete default crop', await zoom.inputValue() === '1' && await page.locator(`[name="photo_${photo.id}_focalX"]`).inputValue() === '50' && await page.locator(`[name="photo_${photo.id}_focalY"]`).inputValue() === '50');
  await zoom.fill('1.8');
  const crop = page.locator(`[data-pan-photo="${photo.id}"]`);
  await crop.scrollIntoViewIfNeeded(); await scrollSettled(page);
  await crop.locator('img').evaluate((image) => image.decode());
  const cropBox = await crop.boundingBox();
  await page.mouse.move(cropBox.x + cropBox.width / 2, cropBox.y + cropBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(cropBox.x + cropBox.width / 2 + 20, cropBox.y + cropBox.height / 2 + 12, { steps: 3 });
  await page.mouse.up();
  x = Number(await page.locator(`[name="photo_${photo.id}_focalX"]`).inputValue());
  y = Number(await page.locator(`[name="photo_${photo.id}_focalY"]`).inputValue());
  check('dragging the crop moves the zoomed image in the pointer direction', x < 50 && x > 0 && y < 50 && y > 0);
  await crop.press('Shift+ArrowLeft');
  check('crop keyboard panning moves by ten percent with Shift', Math.abs(Number(await page.locator(`[name="photo_${photo.id}_focalX"]`).inputValue()) - x - 10) < .01);
  x = Number(await page.locator(`[name="photo_${photo.id}_focalX"]`).inputValue());
  y = Number(await page.locator(`[name="photo_${photo.id}_focalY"]`).inputValue());
  check('crop preview fills its clipping frame without stretching', await crop.evaluate((frame) => {
    const image = frame.querySelector('img'); const style = getComputedStyle(image);
    return getComputedStyle(frame).overflow === 'hidden' && style.objectFit === 'cover' && Math.abs(image.clientHeight - frame.clientHeight) <= 1 && Math.abs(image.clientWidth - frame.clientWidth) <= 1;
  }));
  const saveResponse = page.waitForResponse((response) => response.url() === BASE + `/api/admin/drafts/${id}/save` && response.request().method() === 'POST');
  await page.locator('#save-btn').click();
  const saved = await saveResponse;
  check('modular story and focus save successfully', saved.status() === 200 && (await saved.json()).ok);
  await page.reload();
  if (shots) {
    await openPhotos(page);
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: path.join(shots, 'story-photo-zoom-pan.png'), fullPage: true });
  }
  await openContent(page);
  await page.locator('#module-canvas').waitFor({ state: 'visible' });
  check('module order and content survive reload', JSON.stringify(await blocks()) === JSON.stringify(expected));
  const storedPhoto = db.prepare('SELECT * FROM draft_photos WHERE id=?').get(photo.id);
  check('focal settings survive reload in SQLite', storedPhoto.focal_x === x && storedPhoto.focal_y === y);
  check('zoom survives reload in SQLite and the editor form', storedPhoto.zoom === 1.8 && await page.locator(`[name="photo_${photo.id}_zoom"]`).inputValue() === '1.8');
  await redraw(page);
  await page.waitForFunction(() => {
    const frame = document.getElementById('preview');
    const image = frame?.contentDocument?.querySelector('.story-module-image img');
    return image?.complete && image.naturalWidth > 0;
  });
  check('private preview loads the authenticated uploaded image', true);
  check('private preview matches the saved zoom and clips the image', await page.frameLocator('#preview').locator('.story-module-image img').evaluate((image) => image.style.scale === '1.8' && getComputedStyle(image.parentElement).overflow === 'hidden'));
  check('preview keeps scripts disabled in its sandbox', !(await page.locator('#preview').getAttribute('sandbox') || '').split(/\s+/).includes('allow-scripts'));
  // Fit whole photo (issue #82): live preview, disabled zoom and pan, accessible controls, persistence, then back to the crop.
  {
    await openPhotos(page);
    await page.locator('.sb-focus-settings').first().evaluate((details) => { details.open = true; });
    const fitBox = page.getByRole('checkbox', { name: 'Fit whole photo', exact: true });
    const fillGroup = page.getByRole('group', { name: 'Fill behind the photo' });
    const frame = page.locator(`[data-pan-photo="${photo.id}"]`);
    await fitBox.scrollIntoViewIfNeeded(); await scrollSettled(page);
    check('Fit whole photo is an unchecked, labelled checkbox and the fill choice is disabled while it is off', !(await fitBox.isChecked()) && await fillGroup.evaluate((g) => g.disabled) && await frame.getAttribute('data-fit') === null);
    const zoomValueBefore = await page.locator(`[name="photo_${photo.id}_zoom"]`).inputValue();
    await fitBox.check();
    check('turning it on disables zoom, pan and focus controls (kept values are not lost) and enables the fill choice', await page.locator(`[name="photo_${photo.id}_zoom"], [name="photo_${photo.id}_focalX"], [name="photo_${photo.id}_focalY"], [data-zoom-photo="${photo.id}"], [data-center-focus="${photo.id}"], [data-reset-crop="${photo.id}"]`).evaluateAll((els) => els.length >= 7 && els.every((el) => el.disabled)) && !(await fillGroup.evaluate((g) => g.disabled)) && await page.locator(`[name="photo_${photo.id}_zoom"]`).inputValue() === zoomValueBefore && await frame.getAttribute('aria-disabled') === 'true' && await frame.getAttribute('tabindex') === '-1');
    const preview = async () => frame.evaluate((el) => { const img = el.querySelector('img'); const cs = getComputedStyle(img); return { fit: cs.objectFit, scale: cs.scale, bg: getComputedStyle(el).backgroundColor, before: getComputedStyle(el, '::before').backgroundImage, attr: el.dataset.fitFill }; });
    let live = await preview();
    check('the live preview shows the whole photo (object-fit contain, no zoom) over a blurred copy by default', live.fit === 'contain' && live.scale === 'none' && live.attr === 'blur' && /url\(/.test(live.before), JSON.stringify(live));
    await page.getByRole('radio', { name: 'Navy', exact: true }).check();
    live = await preview();
    check('choosing Navy fills the preview with #0B3954', live.attr === 'navy' && live.bg === 'rgb(11, 57, 84)', JSON.stringify(live));
    await page.getByRole('radio', { name: 'Page color', exact: true }).check();
    live = await preview();
    check('choosing Page color fills the preview with the page background', live.attr === 'paper' && live.bg === await page.evaluate(() => { const probe = document.createElement('div'); probe.style.background = 'var(--bg)'; document.body.append(probe); const c = getComputedStyle(probe).backgroundColor; probe.remove(); return c; }), JSON.stringify(live));
    await page.getByRole('radio', { name: 'Blurred photo', exact: true }).check();
    const targets = await page.evaluate(() => [...document.querySelectorAll('.sb-fit-toggle, .sb-fit-fill label')].map((el) => Math.round(el.getBoundingClientRect().height)));
    check('the checkbox row and every fill option are at least 44px tall', targets.length === 4 && targets.every((h) => h >= 44), targets.join(','));
    await fitBox.focus();
    await page.keyboard.press('Space');
    check('the checkbox works from the keyboard', !(await fitBox.isChecked()) && await frame.getAttribute('data-fit') === null && await page.locator(`[name="photo_${photo.id}_zoom"]`).evaluate((el) => !el.disabled));
    await page.keyboard.press('Space');
    await page.getByRole('radio', { name: 'Navy', exact: true }).check();
    const fitSave = page.waitForResponse((response) => response.url() === BASE + `/api/admin/drafts/${id}/save` && response.request().method() === 'POST');
    await page.locator('#save-btn').click();
    check('saving with Fit whole photo on succeeds', (await fitSave).status() === 200);
    await page.reload();
    await openPhotos(page);
    await page.locator('.sb-focus-settings').first().evaluate((details) => { details.open = true; });
    const stored = db.prepare('SELECT zoom, fit, fit_fill FROM draft_photos WHERE id=?').get(photo.id);
    check('fit and fill are stored, the saved zoom is untouched, and the editor reopens with them on', stored.fit === 'contain' && stored.fit_fill === 'navy' && stored.zoom === 1.8 && await fitBox.isChecked() && await page.getByRole('radio', { name: 'Navy', exact: true }).isChecked() && await page.locator(`[name="photo_${photo.id}_zoom"]`).isDisabled() && await frame.getAttribute('data-fit') === 'contain');
    if (shots) { await page.evaluate(() => scrollTo(0, 0)); await page.screenshot({ path: path.join(shots, 'story-photo-fit-whole.png'), fullPage: true }); }
    await fitBox.uncheck();
    check('unticking without a reload brings the crop back: the preview is object-fit cover and the pan and zoom controls are enabled again', await frame.evaluate((el) => getComputedStyle(el.querySelector('img')).objectFit === 'cover' && el.querySelector('img').style.objectFit === '') && await page.locator(`[name="photo_${photo.id}_zoom"], [data-reset-crop="${photo.id}"]`).evaluateAll((els) => els.length === 2 && els.every((el) => !el.disabled)) && await frame.getAttribute('data-fit') === null);
    const fitOff = page.waitForResponse((response) => response.url() === BASE + `/api/admin/drafts/${id}/save` && response.request().method() === 'POST');
    await page.locator('#save-btn').click();
    check('turning it off and saving restores the crop', (await fitOff).status() === 200 && db.prepare('SELECT zoom, fit FROM draft_photos WHERE id=?').get(photo.id).fit === 'cover');
    await page.reload();
    check('the earlier zoom and focus come back after switching the fit off', db.prepare('SELECT zoom, focal_x FROM draft_photos WHERE id=?').get(photo.id).zoom === 1.8 && await page.locator(`[name="photo_${photo.id}_zoom"]`).inputValue() === '1.8');
    await openContent(page);
    await page.locator('#module-canvas').waitFor({ state: 'visible' });
  }
  const canvasHeading = page.frameLocator('#preview').locator(`[data-module-id="${expected.find((block) => block.type === 'heading').id}"]`);
  await openPreview(page);
  await canvasHeading.press('Enter');
  check('Enter on a canvas module selects it, highlights it and focuses its inspector field', await canvasHeading.getAttribute('data-preview-selected') !== null && await canvasHeading.evaluate((module) => module.style.outline.includes('3px')) && await page.locator('[data-module-field="text"]').evaluate((field) => field === document.activeElement) && await page.locator('#module-title').textContent() === 'Heading settings');
  const canvasQuote = page.frameLocator('#preview').locator(`[data-module-id="${expected.find((block) => block.type === 'quote').id}"]`);
  await openPreview(page);
  await canvasQuote.press('Space');
  check('Space selects a different canvas module and clears the previous highlight', await canvasQuote.getAttribute('data-preview-selected') !== null && await canvasHeading.getAttribute('data-preview-selected') === null && await page.locator('#module-title').textContent() === 'Quote settings');
  const canvasUrl = await page.locator('#preview').evaluate((frame) => frame.contentWindow.location.href);
  await openPreview(page);
  await page.frameLocator('#preview').locator('a[href="https://example.invalid/synthetic-details"]').click();
  check('canvas links select settings without navigating the private preview', await page.locator('#module-title').textContent() === 'Button / link settings' && await page.locator('[data-module-field="label"]').evaluate((field) => field === document.activeElement) && await page.locator('#preview').evaluate((frame) => frame.contentWindow.location.href) === canvasUrl);
  if (shots) await page.screenshot({ path: path.join(shots, 'story-builder-canvas-selection.png') });
  await page.locator('#story-builder .sb-drag-help').first().click();
  await page.keyboard.press('/');
  check('"/" jumps to the module search and opens the Modules tab (not while typing in a field)', await page.locator('[data-studio-tab=modules]').getAttribute('aria-selected') === 'true' && await page.evaluate(() => document.activeElement?.id === 'module-library-search'));
  await page.keyboard.type('a/b');
  check('"/" is typed normally inside a field', await page.locator('#module-library-search').inputValue() === 'a/b');
  await page.locator('#module-library-reset').click();
  await page.locator('.ed-insert').first().click();
  check('a plus button between modules opens the Modules tab to insert after that module', await page.locator('[data-studio-tab=modules]').getAttribute('aria-selected') === 'true' && await page.evaluate(() => document.activeElement?.id === 'module-library-search') && await page.locator('#module-outline [data-select-module][aria-current=true]').count() === 1);
  await openPreview(page);
  await page.locator('[data-preview-width=phone]').click();
  check('the preview dialog narrows to a phone width with the Phone toggle', (await page.locator('#preview').boundingBox()).width <= 376 && await page.locator('[data-preview-width=phone]').getAttribute('aria-pressed') === 'true');
  await page.locator('[data-preview-width=desktop]').click();
  await closePreview(page);

  const axePath = process.env.AXE_JS || (() => { try { return playwrightRequire.resolve('axe-core/axe.min.js'); } catch { return ''; } })();
  if (axePath && fs.existsSync(axePath)) {
    await page.addScriptTag({ path: axePath });
    await openPreview(page);
    check('canvas keeps native heading and list semantics while exposing keyboard selection', await canvasHeading.evaluate((heading) => heading.matches('h2,h3') && !heading.hasAttribute('role') && heading.tabIndex === 0) && await page.frameLocator('#preview').getByRole('heading', { name: 'A synthetic heading', exact: true }).count() === 1 && await page.frameLocator('#preview').getByRole('list').filter({ hasText: 'First synthetic item' }).getByRole('listitem').count() === 2);
    // Sandbox scripts stay disabled. Audit an exact snapshot of the enhanced frame DOM
    // in a diagnostic page, where axe's asynchronous checks can execute.
    const canvasSnapshot = await page.locator('#preview').evaluate((frame) => frame.contentDocument.documentElement.outerHTML);
    const canvasBox = await page.locator('#preview').boundingBox();
    const canvasAudit = await context.newPage();
    await canvasAudit.setViewportSize({ width: Math.round(canvasBox.width), height: Math.round(canvasBox.height) });
    await canvasAudit.setContent(canvasSnapshot);
    await canvasAudit.evaluate(fs.readFileSync(axePath, 'utf8'));
    const canvasViolations = await canvasAudit.evaluate(async () => (await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })).violations.map(({ id, impact, nodes }) => ({ id, impact, nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })) })));
    await canvasAudit.close();
    await closePreview(page);
    if (shots) fs.writeFileSync(path.join(shots, 'editor-canvas-axe-results.json'), JSON.stringify(canvasViolations, null, 2));
    if (canvasViolations.length) console.error(JSON.stringify(canvasViolations, null, 2));
    check('enhanced canvas DOM snapshot passes axe WCAG A/AA checks', canvasViolations.length === 0);

    const accessibility = [];
    for (const panel of ['content', 'modules', 'settings', 'photos', 'review', 'history']) {
      if (panel === 'content') await openContent(page); else if (panel === 'photos') await openPhotos(page); else await openTab(page, panel);
      const violations = await page.evaluate(async () => (await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })).violations.map(({ id, impact, nodes }) => ({ id, impact, nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })) })));
      accessibility.push({ panel, violations });
    }
    if (shots) fs.writeFileSync(path.join(shots, 'editor-axe-results.json'), JSON.stringify(accessibility, null, 2));
    if (accessibility.some((result) => result.violations.length)) console.error(JSON.stringify(accessibility, null, 2));
    check('every editor part (canvas with module settings, modules, story settings, photos, publishing and history) passes axe WCAG A/AA checks', accessibility.every((result) => result.violations.length === 0));
    await openContent(page);
  } else console.log('SKIP editor axe checks: install axe-core or set AXE_JS');
  if (shots) {
    await openPhotos(page);
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: path.join(shots, 'story-photos-desktop.png') });
    await openContent(page);
    await page.evaluate(() => scrollTo(0, 0));
    await page.locator(`[data-select-module="${expected.find((block) => block.type === 'heading').id}"]`).click();
    await page.locator('#preview').evaluate((frame) => frame.contentWindow.scrollTo(0, 0));
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: path.join(shots, 'story-builder-desktop.png') });
  }
  await page.setViewportSize({ width: 390, height: 900 });
  await openPhotos(page);
  check('phone crop controls reflow without horizontal overflow and retain touch targets', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && [...document.querySelectorAll('.sb-zoom-controls button')].every((button) => button.getBoundingClientRect().height >= 44)));
  if (shots) {
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: path.join(shots, 'story-photo-zoom-pan-mobile.png'), fullPage: true });
  }
  await openContent(page);
  await page.waitForTimeout(100);
  check('editor reflows without horizontal overflow at 390px', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  const previewDialog = page.locator('#ed-preview-dialog');
  check('phone editor is one column: the canvas first, the sidebar stacked below it at full width, and no preview until Preview is pressed', await page.evaluate(() => { const c = document.querySelector('.ed-canvas').getBoundingClientRect(), s = document.querySelector('.ed-sidebar').getBoundingClientRect(); return s.top >= c.bottom - 1 && Math.abs(s.width - c.width) < 2; }) && !(await previewDialog.evaluate((d) => d.open)) && !(await page.locator('#ed-resize').isVisible()) && !(await page.locator('#ed-layout-button').isVisible()));
  await openPreview(page);
  check('Preview opens the draft preview in a modal dialog', await previewDialog.evaluate((d) => d.open && d.matches(':modal')) && await previewDialog.isVisible());
  check('while the preview is open the editor behind it is inert, so focus cannot reach it', await page.locator('#story-builder').evaluate((panel) => !!panel.closest('[inert]')) && await page.locator('#ed-bar').evaluate((bar) => bar.inert) && await page.locator('.ed-sidebar').evaluate((side) => !!side.closest('[inert]')));
  for (let i = 0; i < 8; i++) await page.keyboard.press('Tab');
  check('Tab stays inside the open preview dialog', await page.evaluate(() => !!document.activeElement?.closest('#ed-preview-dialog')));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement?.matches('[data-studio-preview]'));
  check('Escape closes the preview, gives the editor back and returns focus to the Preview button', !(await previewDialog.evaluate((d) => d.open)) && await page.locator('#story-builder').evaluate((panel) => !panel.closest('[inert]')) && await page.evaluate(() => document.activeElement?.matches('[data-studio-preview]')));
  await openPreview(page);
  await closePreview(page);
  check('Close preview returns to the editor', !(await previewDialog.isVisible()) && await page.locator('#module-inspector').count() === 1 && await page.locator('#story-builder').evaluate((panel) => !panel.closest('[inert]')));

  check('phone header scrolls normally and desktop actions leave the focus order', await page.locator('#ed-bar').evaluate((head) => !['sticky', 'fixed'].includes(getComputedStyle(head).position)) && !(await page.locator('#save-btn').isVisible()) && await page.locator('#mobile-save-btn').isVisible());
  await page.locator('#module-fields').scrollIntoViewIfNeeded();
  const phoneSave = page.waitForResponse((response) => response.url() === BASE + `/api/admin/drafts/${id}/save` && response.request().method() === 'POST');
  await page.locator('#mobile-save-btn').click();
  check('phone action bar saves through the existing authenticated form', (await phoneSave).status() === 200);
  const bar = await page.locator('.studio-mobile-actions').boundingBox();
  check('phone actions stay compact and visible at the viewport edge', bar && bar.height < 100 && Math.abs(bar.y + bar.height - 900) < 2);
  await page.locator('.studio-mobile-actions [data-open-panel="review"]').click();
  check('phone Review action opens the publishing review panel', await page.locator('#studio-panel-review').isVisible());
  await openContent(page);
  await page.locator('[data-select-module]').last().click();
  await page.locator('#module-fields').scrollIntoViewIfNeeded();
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  check('bottom content remains scrollable above the phone action bar', await page.locator('#module-fields').evaluate((fields) => fields.getBoundingClientRect().bottom <= document.querySelector('.studio-mobile-actions').getBoundingClientRect().top));
  if (shots) {
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: path.join(shots, 'story-builder-mobile.png') });
  }
  await page.locator('[data-studio-tab=settings]').focus();
  await page.keyboard.press('Enter');
  check('sidebar tabs open one panel at a time (aria-selected set, every other panel hidden and inert)', await page.locator('#studio-panel-settings').isVisible() && await page.locator('[data-studio-tab=settings]').getAttribute('aria-selected') === 'true' && await page.locator('#studio-panel-modules').evaluate((panel) => panel.hidden && panel.inert) && await page.locator('#studio-panel-module').evaluate((panel) => panel.hidden && panel.inert));
  await page.keyboard.press('ArrowRight');
  check('arrow keys move between the sidebar tabs (roving tabindex, the new tab is selected and focused)', await page.locator('[data-studio-tab=review]').getAttribute('aria-selected') === 'true' && await page.evaluate(() => document.activeElement?.matches('[data-studio-tab=review]')) && await page.locator('[data-studio-tab=settings]').getAttribute('tabindex') === '-1');
  check('the sidebar is a labelled tablist with a tabpanel for each tab', await page.locator('[role=tablist]').count() === 1 && await page.locator('[role=tab]:visible').count() === 5 && await page.locator('[role=tabpanel]').count() === 5 && await page.locator('[role=tabpanel][aria-labelledby]').count() === 5);
  await openContent(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator('[data-studio-tab=review]').click();
  await Promise.all([page.waitForURL((url) => url.searchParams.get('n') === 'published'), page.locator('#publish-form button').click()]);
  const row = draft();
  check('local Publish creates a live modular story', row.status === 'published' && !!row.slug);
  await openContent(page);
  await redraw(page);
  await page.waitForFunction(() => document.getElementById('preview')?.contentDocument?.querySelector('[data-module-id]'));
  check('published draft preview renders its saved title and modules from disabled fields', await page.frameLocator('#preview').locator('h1').textContent() === row.title && await page.frameLocator('#preview').locator('[data-module-id]').count() === expected.length);
  check('published draft preview has no editable canvas affordances', await page.frameLocator('#preview').locator('[data-module-id][tabindex], [data-preview-selected]').count() === 0);
  const forgedPreview = new FormData();
  forgedPreview.set('title', 'This unsaved title must be ignored');
  forgedPreview.set('storyBlocks', 'invalid-json');
  forgedPreview.set(`photo_${photo.id}_focalX`, '0');
  forgedPreview.set(`photo_${photo.id}_zoom`, '3');
  const closedPreview = await post(`/admin/drafts/${id}/preview`, forgedPreview);
  const closedDoc = await previewAnswer(closedPreview);
  check('readonly preview ignores posted replacement content and uses stored photo crop', closedPreview.status === 200 && closedDoc.ok && closedDoc.doc.includes(row.title) && !closedDoc.doc.includes('This unsaved title must be ignored') && closedDoc.doc.includes(`object-position:${x}% ${y}%`) && closedDoc.doc.includes('scale:1.8;'));


  const publicPage = await context.newPage();
  await publicPage.goto(BASE + `/stories/${row.slug}/`);
  const renderedIds = await publicPage.locator('[data-module-id]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-module-id')));
  check('published modules retain their saved order', JSON.stringify(renderedIds) === JSON.stringify(expected.map((block) => block.id)));
  check('inline image is rendered once rather than duplicated in the hero/gallery', await publicPage.locator('article img').count() === 1);
  check('an all-inline story keeps its global photo credit exactly once', (await publicPage.locator('article').innerText()).split('Synthetic Photographer').length - 1 === 1);
  const focus = await publicPage.locator('.story-module-image img').evaluate((image) => image.style.objectPosition);
  check('published image uses the persisted focal point', focus === `${x}% ${y}%`);
  check('published image keeps its zoom inside a clipping link to the original', await publicPage.locator('.story-module-image img').evaluate((image) => image.style.scale === '1.8' && image.parentElement.href === image.src && getComputedStyle(image.parentElement).overflow === 'hidden'));
  const original = await fetch(BASE + await publicPage.locator('.story-module-image img').getAttribute('src'));
  check('crop adjustments leave the original uploaded bytes intact', original.ok && Buffer.from(await original.arrayBuffer()).equals(png));
  const feed = await (await fetch(BASE + '/stories.json')).json();
  const feedStory = feed.stories.find((story) => story.id === row.slug);
  check('public feed adds crop metadata without changing its version', feed.version === 1 && feedStory?.photoFocus?.[0]?.zoom === 1.8 && feedStory.photoFocus[0].focalX === x);
  check('published action link remains functional content', await publicPage.locator('article a[href="https://example.invalid/synthetic-details"]').count() === 1);
  await publicPage.goto(BASE + '/');
  const storyCard = publicPage.locator(`.card[href="/stories/${row.slug}/"]`).filter({ has: publicPage.locator('img') }).first();
  check('public story cards preserve crop metadata in their own clipping frame', await storyCard.locator('img').evaluate((image) => image.style.scale === '1.8' && getComputedStyle(image.closest('.media')).overflow === 'hidden'));
  // Publish a separate synthetic legacy story to protect the existing lead/layout credit paths.
  const createLegacy = async () => {
    const response = await post('/api/admin/drafts/new', new FormData());
    assert.equal(response.status, 303);
    return Number(response.headers.get('location').split('/').pop());
  };
  let legacyId = await createLegacy();
  const legacyDraft = () => db.prepare('SELECT * FROM drafts WHERE id=?').get(legacyId);
  const credit = 'Synthetic Photographer <em>escaped credit</em>';
  const saveLegacy = async (photoLayout, bodyText = legacy) => {
    const data = new FormData();
    for (const [key, value] of Object.entries({ version: legacyDraft().updated_at, title: 'Synthetic legacy credit', author: 'Synthetic Editor', section: 'news', area: 'conference', date: new Date().toISOString().slice(0, 10), body: bodyText, photoCredit: credit, photoLayout })) data.set(key, String(value));
    assert.equal((await post(`/api/admin/drafts/${legacyId}/save`, data)).status, 200);
  };
  const uploadLegacy = async () => {
    const data = new FormData(); data.set('version', String(legacyDraft().updated_at)); data.set('op', 'upload'); data.set('photos', new Blob([png], { type: 'image/png' }), 'synthetic.png');
    assert.equal((await post(`/api/admin/drafts/${legacyId}/photos`, data)).status, 303);
  };
  const publishLegacy = async () => {
    const data = new FormData(); data.set('version', String(legacyDraft().updated_at));
    const publishResponse = await post(`/api/admin/drafts/${legacyId}/publish`, data);
    assert.equal(publishResponse.status, 303);
    assert.ok(!/[?&]e=/.test(publishResponse.headers.get('location') || ''), `publish was refused: ${publishResponse.headers.get('location')}`);
    await publicPage.goto(BASE + `/stories/${legacyDraft().slug}/`);
  };
  // A save is settled when nothing is in flight and the version has stopped moving (an autosave may overlap an explicit Save).
  const settleSaves = async (pg) => {
    let last = -1;
    for (let i = 0; i < 20; i++) {
      await pg.waitForFunction(() => !/Saving/.test(document.getElementById('save-status').textContent));
      await pg.waitForTimeout(700);
      const now = legacyDraft().updated_at;
      if (now === last) return;
      last = now;
    }
  };
  await saveLegacy('one'); await publishLegacy();
  check('a legacy story with zero photos does not gain a dangling credit', !(await publicPage.locator('article').innerText()).includes(credit));
  legacyId = await createLegacy();
  await saveLegacy('one'); await uploadLegacy();
  const legacyPhoto = db.prepare('SELECT id FROM draft_photos WHERE draft_id=?').get(legacyId);
  const cropForm = new FormData();
  for (const [key, value] of Object.entries({ version: legacyDraft().updated_at, title: legacyDraft().title, author: 'Synthetic Editor', section: 'news', area: 'conference', date: legacyDraft().date, body: legacy, photoCredit: credit, [`photo_${legacyPhoto.id}_zoom`]: 2 })) cropForm.set(key, String(value));
  assert.equal((await post(`/api/admin/drafts/${legacyId}/save`, cropForm)).status, 200);
  await publishLegacy();
  check('legacy lead photo credit appears once and remains escaped text', (await publicPage.locator('article').innerText()).split(credit).length - 1 === 1 && await publicPage.locator('article em').count() === 0);
  check('zoomed legacy lead photos clip and retain their original enlargement link', await publicPage.locator('.story-lead-crop img').evaluate((image) => image.style.scale === '2' && image.parentElement.href === image.src && getComputedStyle(image.parentElement).overflow === 'hidden'));
  legacyId = await createLegacy();
  await saveLegacy('twoUp'); await uploadLegacy(); await uploadLegacy();
  const pairPhotos = db.prepare('SELECT id FROM draft_photos WHERE draft_id=? ORDER BY position').all(legacyId);
  const pairForm = new FormData();
  for (const [key, value] of Object.entries({ version: legacyDraft().updated_at, title: legacyDraft().title, author: 'Synthetic Editor', section: 'news', area: 'conference', date: legacyDraft().date, body: legacy, photoCredit: credit, photoLayout: 'twoUp' })) pairForm.set(key, String(value));
  for (const photo of pairPhotos) { pairForm.set(`photo_${photo.id}_zoom`, '2.2'); pairForm.set(`photo_${photo.id}_focalX`, '0'); pairForm.set(`photo_${photo.id}_focalY`, '100'); }
  assert.equal((await post(`/api/admin/drafts/${legacyId}/save`, pairForm)).status, 200);
  await publishLegacy();
  check('noninline photo layout keeps the existing credit exactly once', await publicPage.locator('[data-photo-layout="twoUp"]').count() === 1 && (await publicPage.locator('article').innerText()).split(credit).length - 1 === 1);
  check('paired photos clip zoom at edge focal points without losing their links', await publicPage.locator('[data-photo-layout="twoUp"] img').evaluateAll((images) => images.length === 2 && images.every((image) => image.style.scale === '2.2' && image.style.objectPosition === '0% 100%' && getComputedStyle(image.parentElement).overflow === 'hidden' && image.parentElement.href === image.src)));
  legacyId = await createLegacy();
  await saveLegacy('one'); await uploadLegacy(); await uploadLegacy();
  await page.goto(BASE + `/admin/drafts/${legacyId}`);
  await openContent(page);
  await page.locator('#f-body').fill('Before the inline photo.\n\nAfter the inline photo.');
  await page.locator('#f-body').evaluate((body) => { body.setSelectionRange(24, 24); });
  await page.locator('#inline-photo-choice').selectOption('2');
  await page.locator('#insert-inline-photo').click();
  check('Markdown Insert photo places the chosen story-owned marker at the cursor', (await page.locator('#f-body').inputValue()).includes('{{photo 2}}'));
  check('Insert photo offers column width, wide, full, left and right (issue #86)', JSON.stringify(await page.locator('#inline-photo-placement option').evaluateAll((o) => o.map((x) => x.value))) === JSON.stringify(['', 'wide', 'full', 'left', 'right']));
  await page.locator('#f-body').evaluate((body) => { body.setSelectionRange(body.value.length, body.value.length); });
  await page.locator('#inline-photo-choice').selectOption('1'); await page.locator('#inline-photo-placement').selectOption('right');
  await page.locator('#insert-inline-photo').click();
  check('the chosen option is written into the marker', (await page.locator('#f-body').inputValue()).includes('{{photo 1 right}}'));
  await page.locator('#f-body').evaluate((body) => { body.value = body.value.replace('\n\n{{photo 1 right}}\n\n', ''); body.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('#inline-photo-placement').selectOption('');
  await redraw(page);
  await page.waitForFunction(() => document.getElementById('preview')?.contentDocument?.querySelector('.story-inline-photo img'));
  check('Markdown private preview resolves the marker through the authenticated photo endpoint', await page.frameLocator('#preview').locator('.story-inline-photo img').getAttribute('src').then((src) => /^\/api\/admin\/photos\/\d+$/.test(src)));
  const inlineSave = page.waitForResponse((response) => response.url() === BASE + `/api/admin/drafts/${legacyId}/save` && response.request().method() === 'POST');
  await page.locator('#save-btn').click(); assert.equal((await inlineSave).status(), 200);
  await publishLegacy();
  check('published photo marker is inline once and excluded from the separate photo group', await publicPage.locator('.prose .story-inline-photo').count() === 1 && await publicPage.locator('article img').count() === 2 && await publicPage.locator('.gallery').count() === 0);
  await publicPage.locator('.story-inline-photo a').click();
  check('inline marker photos use the existing enlargement viewer', await publicPage.locator('dialog.viewer').evaluate((dialog) => dialog.open));
  await publicPage.keyboard.press('Escape');
  legacyId = await createLegacy();
  await saveLegacy('heroGrid'); await uploadLegacy(); await uploadLegacy(); await uploadLegacy();
  await page.goto(BASE + `/admin/drafts/${legacyId}`);
  await openContent(page);
  await page.locator('#f-body').fill('Before the gallery.\n\nAfter the gallery.');
  await page.locator('#gallery-photo-start').selectOption('3');
  await page.locator('#gallery-photo-end').selectOption('1');
  await page.locator('#insert-inline-gallery').click();
  check('gallery picker refuses reversed ranges without changing the text', !(await page.locator('#f-body').inputValue()).includes('{{gallery') && (await page.locator('#gallery-marker-status').innerText()).includes('ascending'));
  await page.locator('#gallery-photo-start').selectOption('1'); await page.locator('#gallery-photo-end').selectOption('3'); await page.locator('#gallery-columns').selectOption('3');
  await page.locator('#insert-inline-gallery').click();
  check('gallery picker inserts its bounded range and chosen columns', (await page.locator('#f-body').inputValue()).includes('{{gallery 1-3 columns=3}}'));
  const gallerySave = page.waitForResponse((response) => response.url() === BASE + `/api/admin/drafts/${legacyId}/save` && response.request().method() === 'POST');
  await page.locator('#save-btn').click(); assert.equal((await gallerySave).status(), 200);
  await publishLegacy();
  check('published gallery renders every selected slot exactly once', await publicPage.locator('.story-inline-gallery img').count() === 3 && await publicPage.locator('article img').count() === 3);
  for (const [width, columns] of [[1440, 3], [390, 2]]) {
    await publicPage.setViewportSize({ width, height: 900 });
    check(`gallery uses ${columns} columns at ${width}px without overflow`, await publicPage.locator('.story-inline-gallery').evaluate((el, count) => getComputedStyle(el).gridTemplateColumns.split(' ').length === count && document.documentElement.scrollWidth <= innerWidth, columns));
    if (shots) await publicPage.screenshot({ path: path.join(shots, `story-gallery-${width}.png`), fullPage: true });
  }
  await publicPage.locator('.story-inline-gallery a').first().click();
  check('gallery photos use the same enlargement viewer', await publicPage.locator('dialog.viewer').evaluate((dialog) => dialog.open));
  await publicPage.keyboard.press('Escape');
  legacyId = await createLegacy(); await saveLegacy('twoUp'); await uploadLegacy(); await uploadLegacy();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(BASE + `/admin/drafts/${legacyId}`); await openContent(page); await splitModules(page);
  await addModule(page, 'gallery');
  const visualBefore = JSON.parse(await page.locator('#story-blocks').inputValue());
  assert.equal(visualBefore.at(-1).type, 'gallery'); assert.equal(visualBefore.at(-1).photos.length, 2);
  check('Gallery module selects the available story photos and exposes labelled controls', visualBefore.at(-1).type === 'gallery' && visualBefore.at(-1).photos.length === 2 && await page.locator('#module-fields').getByLabel('Gallery columns', { exact: true }).count() === 1);
  await page.getByRole('button', { name: 'Move gallery photo 2 earlier', exact: true }).focus();
  await page.keyboard.press('Enter');
  check('gallery keyboard reorder retains focus on the moved row at the boundary', await page.locator('[data-gallery-order="0"]').evaluate((el) => el === document.activeElement));
  await page.locator('#module-fields').getByLabel('Gallery columns', { exact: true }).selectOption('3');
  const visualOrdered = JSON.parse(await page.locator('#story-blocks').inputValue());
  check('Gallery keyboard controls reverse ordered stable IDs and save column settings', visualOrdered.at(-1).photos[0].photoId === visualBefore.at(-1).photos[1].photoId && visualOrdered.at(-1).columns === 3);
  await page.getByRole('button', { name: 'Duplicate module', exact: true }).click();
  check('Gallery duplication uses a new module ID and retains photo ordering', JSON.parse(await page.locator('#story-blocks').inputValue()).at(-1).id !== visualOrdered.at(-1).id);
  await page.locator('#blocks-undo').click();
  check('Gallery duplication can be undone atomically', JSON.stringify(JSON.parse(await page.locator('#story-blocks').inputValue())) === JSON.stringify(visualOrdered));
  await redraw(page);
  await page.waitForFunction(() => document.getElementById('preview')?.contentDocument?.querySelectorAll('.story-inline-gallery img').length === 2);
  const visualSave = page.waitForResponse((response) => response.url() === BASE + `/api/admin/drafts/${legacyId}/save` && response.request().method() === 'POST');
  await page.locator('#save-btn').click(); assert.equal((await visualSave).status(), 200);
  // An earlier in-flight autosave may satisfy visualSave; publish only the intended post-undo snapshot.
  const expectedVisual = normalizeStoryBlocks(visualOrdered);
  for (let attempt = 0; attempt < 100 && JSON.stringify(JSON.parse(legacyDraft().story_blocks)) !== JSON.stringify(expectedVisual); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(JSON.parse(legacyDraft().story_blocks), expectedVisual, 'the intended Gallery state must be persisted before direct test publication');
  await publishLegacy();
  check('published Gallery module excludes its photos from the surrounding layout', await publicPage.locator('.story-inline-gallery img').count() === 2 && await publicPage.locator('article img').count() === 2 && await publicPage.locator('[data-photo-layout]').count() === 0);
  legacyId = await createLegacy(); await saveLegacy('heroGrid'); await uploadLegacy();
  await page.goto(BASE + `/admin/drafts/${legacyId}`);
  await openTab(page, 'settings');
  await page.locator('input[name=announcementKind][value=event]').check(); await openTab(page, 'settings');
  await page.locator('[name=eventDate]').fill('2026-12-01'); await page.locator('[name=eventLocation]').fill('Synthetic Hall <north>');
  await page.locator('[name=announcementLink0Label]').fill('Register'); await page.locator('[name=announcementLink0Url]').fill('https://example.invalid/register');
  await page.locator('[name=announcementVideo]').fill('https://youtu.be/abcdefghijk');
  const flyerPhotoId = db.prepare('SELECT id FROM draft_photos WHERE draft_id=?').get(legacyId).id;
  await page.locator('[name="photo_' + flyerPhotoId + '_zoom"]').evaluate((el) => { el.value = '3'; });
  await openContent(page); await splitModules(page);
  await addModule(page, 'flyer');
  await openPhotos(page); await page.locator('[name="photo_' + flyerPhotoId + '_alt"]').fill('Corrected synthetic flyer description'); await openContent(page);
  await addModule(page, 'video'); await page.locator('[data-module-field=label]').fill('Synthetic event overview'); await page.locator('[data-module-field=url]').fill('https://vimeo.com/12345678');
  await addModule(page, 'button'); await page.locator('[data-module-field=label]').fill('Event page'); await page.locator('[data-module-field=url]').fill('https://example.invalid/event');
  await redraw(page);
  await page.waitForFunction(() => { const doc = document.getElementById('preview')?.contentDocument; return doc?.querySelector('.story-flyer img') && doc.querySelectorAll('.story-module-video a').length === 2; });
  check('announcement private preview shows the full flyer and safe provider links without players', await page.frameLocator('#preview').locator('iframe,[data-load-video]').count() === 0 && await page.frameLocator('#preview').locator('.story-flyer img').evaluate((img) => img.alt === 'Corrected synthetic flyer description' && !img.style.scale && !img.style.aspectRatio.includes('16')));
  const announcementSave = page.waitForResponse((response) => response.url() === BASE + `/api/admin/drafts/${legacyId}/save` && response.request().method() === 'POST');
  await page.locator('#save-btn').click(); assert.equal((await announcementSave).status(), 200); await settleSaves(page); await publishLegacy();
  check('announcement publishes details, module links and one uncropped flyer', await publicPage.locator('.story-flyer img').count() === 1 && await publicPage.locator('article img').count() === 1 && (await publicPage.locator('.announcement-details').innerText()).includes('Synthetic Hall <north>') && await publicPage.getByRole('link', { name: 'Event page', exact: true }).count() === 1);
  check('announcement video players make no embedded request before reader action', await publicPage.locator('iframe').count() === 0 && await publicPage.locator('[data-load-video]').count() === 2);
  const mediaFeed = await (await fetch(BASE + '/stories.json')).json();
  check('feed keeps version1 and adds typed announcement fields', mediaFeed.version === 1 && mediaFeed.stories.find((s) => s.id === legacyDraft().slug)?.announcement?.kind === 'event');
  for (const width of [1440, 390]) {
    await publicPage.setViewportSize({ width, height: 1000 });
    check(`flyer stays full aspect and article fits at ${width}px`, await publicPage.locator('.story-flyer img').evaluate((img) => Math.abs(img.getBoundingClientRect().height / img.getBoundingClientRect().width - img.naturalHeight / img.naturalWidth) < .02 && !img.style.scale && document.documentElement.scrollWidth <= innerWidth));
    if (shots) await publicPage.screenshot({ path: path.join(shots, `announcement-story-${width}.png`), fullPage: true });
  }
  if (process.env.AXE_JS) { await publicPage.addScriptTag({ path: process.env.AXE_JS }); const scan = await publicPage.evaluate(async () => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })); check('announcement details, flyer, buttons and video affordances pass axe', scan.violations.length === 0); }
  await publicPage.getByRole('button', { name: 'Play video: Announcement video', exact: true }).focus(); await publicPage.keyboard.press('Enter');
  check('keyboard Play loads only the derived privacy-provider iframe with a title', await publicPage.locator('iframe').count() === 1 && await publicPage.locator('iframe').getAttribute('src') === 'https://www.youtube-nocookie.com/embed/abcdefghijk?rel=0' && await publicPage.locator('iframe').getAttribute('title') === 'Announcement video');
  check('video opens a labelled native popup and focuses its close control', await publicPage.locator('dialog.story-video-dialog').evaluate((d) => d.open && d.getAttribute('aria-labelledby') === 'story-video-title' && d.querySelector('button') === document.activeElement));
  await publicPage.frameLocator('dialog.story-video-dialog iframe').getByText('Local mock video player').waitFor();
  if (process.env.AXE_JS) { const scan = await publicPage.evaluate(async () => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })); check('open video popup passes axe', scan.violations.length === 0); }
  for (const width of [1440, 390]) {
    await publicPage.setViewportSize({ width, height: 900 });
    check(`video popup stays inside the viewport at ${width}px`, await publicPage.locator('dialog.story-video-dialog').evaluate((d) => { const r = d.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth; }));
    if (shots) await publicPage.screenshot({ path: path.join(shots, `video-popup-${width}.png`), fullPage: true });
  }
  await publicPage.keyboard.press('Escape');
  await publicPage.waitForFunction(() => !document.querySelector('dialog.story-video-dialog')?.open && !document.querySelector('dialog.story-video-dialog iframe'));
  check('Escape closes the popup, removes its player and restores opener focus', await publicPage.locator('iframe').count() === 0 && await publicPage.getByRole('button', { name: 'Play video: Announcement video', exact: true }).evaluate((b) => b === document.activeElement) && await publicPage.locator('html').evaluate((e) => !e.classList.contains('video-open')));
  await publicPage.getByRole('button', { name: 'Play video: Synthetic event overview', exact: true }).click();
  check('another video reuses one popup and derives the Vimeo player', await publicPage.locator('dialog.story-video-dialog').count() === 1 && await publicPage.locator('iframe').getAttribute('src') === 'https://player.vimeo.com/video/12345678');
  await publicPage.getByRole('button', { name: 'Close video', exact: true }).click();
  await publicPage.waitForFunction(() => !document.querySelector('dialog.story-video-dialog')?.open && !document.querySelector('dialog.story-video-dialog iframe'));
  check('close button stops playback and restores the second opener', await publicPage.locator('iframe').count() === 0 && await publicPage.getByRole('button', { name: 'Play video: Synthetic event overview', exact: true }).evaluate((b) => b === document.activeElement));
  await publicPage.getByRole('button', { name: 'Play video: Announcement video', exact: true }).click();
  await publicPage.mouse.click(2, 2);
  await publicPage.waitForFunction(() => !document.querySelector('dialog.story-video-dialog')?.open && !document.querySelector('dialog.story-video-dialog iframe'));
  check('backdrop closes the popup and removes the embedded player', await publicPage.locator('iframe').count() === 0 && !await publicPage.locator('dialog.story-video-dialog').evaluate((d) => d.open));
  legacyId = await createLegacy(); await saveLegacy('one', 'Synthetic inline flyer.\n\n{{photo 1}}\n\nEvent summary.'); await uploadLegacy();
  const markerForm = new FormData(); for (const [key, value] of Object.entries({ version: legacyDraft().updated_at, title: 'Synthetic inline flyer', author: 'Synthetic Editor', section: 'news', area: 'conference', date: legacyDraft().date, body: legacyDraft().body, announcementKind: 'announcement' })) markerForm.set(key, String(value));
  assert.equal((await post(`/api/admin/drafts/${legacyId}/save`, markerForm)).status, 200);
  const markerPreview = await previewAnswer(await post(`/admin/drafts/${legacyId}/preview`, markerForm));
  check('announcement inline marker preview shows one full flyer', (markerPreview.article.match(/<img /g) || []).length === 1 && markerPreview.doc.includes('story-inline-photo story-flyer'));
  await publishLegacy(); check('announcement inline marker publishes one full flyer with no crop', await publicPage.locator('article img').count() === 1 && await publicPage.locator('.story-flyer img').evaluate((img) => !img.style.scale && img.style.aspectRatio === 'auto'));
  await publicPage.goto(BASE + '/announcements/');
  check('public board lists live event and announcement types and exposes navigation', await publicPage.locator('[data-board-kind=event]').count() === 1 && await publicPage.locator('[data-board-kind=announcement]').count() === 1 && await publicPage.locator('.nav a[aria-current=page][href="/announcements/"]').count() === 1);
  await publicPage.getByRole('button', { name: /^Events / }).click();
  check('board filters events and announces its result count', await publicPage.locator('[data-board-kind]:visible').count() === 1 && await publicPage.locator('#board-count').textContent() === '1 update');
  await publicPage.getByRole('button', { name: /^All updates / }).click();
  for (const width of [1440, 390]) {
    await publicPage.setViewportSize({ width, height: 1000 });
    check(`announcements board fits at ${width}px without flyer cropping`, await publicPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.board-flyer img')].every((img) => getComputedStyle(img).objectFit === 'contain')));
    if (shots) await publicPage.screenshot({ path: path.join(shots, `announcements-board-${width}.png`), fullPage: true });
  }
  if (process.env.AXE_JS) { await publicPage.addScriptTag({ path: process.env.AXE_JS }); const boardAxe = await publicPage.evaluate(async () => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })); check('public announcements board passes axe', boardAxe.violations.length === 0); }
  const boardSource = await (await fetch(BASE + '/announcements/')).text();
  check('board server response contains both types and no private photo endpoint', (boardSource.match(/data-board-kind=/g) || []).length === 2 && !boardSource.includes('/api/admin/photos/'));
  // Prime the origin cache, then a human-only local test action removes the announcement.
  const hideAnnouncement = new FormData(); hideAnnouncement.set('slug', legacyDraft().slug);
  const unlisted = await post('/api/admin/stories/unpublish', hideAnnouncement);
  check('local human unpublish succeeds', unlisted.status === 303);
  const boardAfter = await (await fetch(BASE + '/announcements/')).text();
  check('unpublish immediately invalidates cached board and removes that announcement', !boardAfter.includes('data-board-kind="announcement"') && boardAfter.includes('data-board-kind="event"'));
  legacyId = await createLegacy(); await saveLegacy('one'); await uploadLegacy();
  await page.setViewportSize({ width: 1440, height: 1000 }); await page.goto(BASE + `/admin/drafts/${legacyId}`); await openContent(page); await splitModules(page);
  await addModule(page, 'section');
  const sectionState = JSON.parse(await page.locator('#story-blocks').inputValue()), section = sectionState.at(-1);
  check('Section inserts two columns with distinct stable paragraph IDs', section.type === 'section' && section.content.length === 2 && section.content[0][0].id !== section.content[1][0].id && await page.locator('#module-count').textContent() === '4');
  const choose = async (id) => page.locator(`[data-select-module="${id}"]`).click();
  await choose(section.content[0][0].id); await page.locator('[data-module-field=text]').fill('Synthetic left column text.');
  await page.locator('[data-module-field=text]').evaluate((el) => { el.focus(); el.setSelectionRange(10, 14); });
  await page.locator('#module-fields').getByRole('button', { name: 'Bold', exact: true }).focus(); await page.keyboard.press('Enter');
  check('keyboard formatting wraps only selected text and preserves selection/focus', await page.locator('[data-module-field=text]').evaluate((el) => el === document.activeElement && el.value === 'Synthetic **left** column text.' && el.value.slice(el.selectionStart, el.selectionEnd) === 'left'));
  await page.getByLabel('Text alignment', { exact: true }).selectOption('center'); await page.getByLabel('Module spacing', { exact: true }).selectOption('relaxed');
  await page.locator('#blocks-undo').click(); check('formatting settings are atomic undo changes', JSON.parse(await page.locator('#story-blocks').inputValue()).at(-1).content[0][0].spacing === undefined); await page.locator('#blocks-redo').click();
  await addModule(page, 'image');
  await choose(section.content[1][0].id); await page.locator('[data-module-field=text]').fill('Synthetic right column text.');
  // Issue #151: dragging a column child by its handle into the other column is allowed (it follows the same rules as Move to column).
  {
    const handle = await page.locator(`[data-drag-handle="${section.content[1][0].id}"]`).boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2); await page.mouse.down(); await page.mouse.move(handle.x + 20, handle.y + 20, { steps: 4 });
    const target = await page.locator(`#module-outline [data-module-id="${section.content[0][0].id}"]`).boundingBox();
    await page.mouse.move(target.x + 120, target.y + target.height - 1, { steps: 8 }); await page.waitForTimeout(250); await page.mouse.up(); await page.waitForTimeout(150);
  }
  check('a column child dragged by its handle into the other column moves there', JSON.parse(await page.locator('#story-blocks').inputValue()).at(-1).content[1].length === 0 && (await page.locator('#module-status').textContent()).includes('moved to position'));
  await page.locator('#blocks-undo').click();
  await page.getByRole('button', { name: 'Move to column 1', exact: true }).click();
  check('child modules can move across columns without losing content', JSON.parse(await page.locator('#story-blocks').inputValue()).at(-1).content[0].at(-1).text === 'Synthetic right column text.');
  await page.getByRole('button', { name: 'Move to column 2', exact: true }).click();
  await choose(section.id); const beforeSectionDuplicate = await page.locator('#story-blocks').inputValue();
  await page.getByRole('button', { name: 'Duplicate module', exact: true }).click();
  const duplicatedSections = JSON.parse(await page.locator('#story-blocks').inputValue()); const flattenedSections = duplicatedSections.flatMap((b) => [b, ...(b.content?.flat() ?? [])]);
  check('section duplication regenerates every descendant ID', new Set(flattenedSections.map((b) => b.id)).size === flattenedSections.length && duplicatedSections.at(-1).content[0][0].text === 'Synthetic **left** column text.');
  await page.locator('#blocks-undo').click(); check('section duplication is one undo step', await page.locator('#story-blocks').inputValue() === beforeSectionDuplicate);
  await page.getByLabel('Section columns', { exact: true }).selectOption('1');
  check('changing to one column preserves all children in reading order', JSON.parse(await page.locator('#story-blocks').inputValue()).at(-1).content[0].length === 3);
  await page.locator('#blocks-undo').click();
  await openPreview(page);
  await page.waitForFunction((id) => document.getElementById('preview')?.contentDocument?.querySelector(`[data-module-id="${id}"]`), section.content[1][0].id);
  await page.frameLocator('#preview').locator(`[data-module-id="${section.content[1][0].id}"]`).focus(); await page.frameLocator('#preview').locator(`[data-module-id="${section.content[1][0].id}"]`).press('Enter');
  check('keyboard canvas selection opens a nested child inspector', await page.locator('[data-module-field=text]').inputValue() === 'Synthetic right column text.');
  const beforeLayout = await page.locator('#story-blocks').inputValue();
  await openTab(page, 'modules');
  await openGroupOf(page, '#saved-layout-name');
  await page.locator('#saved-layout-name').fill('Synthetic <layout>');
  const savedLayoutResponse = page.waitForResponse((r) => r.url() === BASE + '/api/admin/layouts' && r.request().method() === 'POST');
  await page.locator('#save-story-layout').click(); const savedLayoutJson = await (await savedLayoutResponse).json();
  check('named layout is saved through authenticated API', savedLayoutJson.ok && Number.isSafeInteger(savedLayoutJson.id));
  await page.waitForFunction((id) => document.getElementById('saved-layout-choice')?.value === String(id), savedLayoutJson.id);
  const ownLayouts = await (await fetch(BASE + '/api/admin/layouts', { headers: { Cookie: `__Host-imc_session=${token}` } })).json(); const savedStructure = ownLayouts.layouts.find((l) => l.id === savedLayoutJson.id);
  check('saved structure strips text, links and photo references and keeps finite styling', savedStructure.name === 'Synthetic <layout>' && !JSON.stringify(savedStructure.blocks).includes('Synthetic **left**') && !JSON.stringify(savedStructure.blocks).includes('photoId') && savedStructure.blocks.at(-1).content[0][0].align === 'center');
  const unauthLayout = await fetch(BASE + '/api/admin/layouts', { redirect: 'manual' }); check('saved layouts are not publicly readable', unauthLayout.status === 401 || unauthLayout.status === 303 || unauthLayout.status === 302);
  const otherLayoutUser = Number(db.prepare("INSERT INTO users(email,name,role,status,created_at,updated_at, access) VALUES('other-ui-layout@example.invalid','Other Layout Editor','editor','active',?,?, 'full')").run(now, now).lastInsertRowid);
  const otherLayoutToken = randomBytes(32).toString('base64url'); db.prepare('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)').run(createHash('sha256').update(otherLayoutToken).digest('hex'), otherLayoutUser, now, now, now + 3600_000);
  const otherLayouts = await (await fetch(BASE + '/api/admin/layouts', { headers: { Cookie: `__Host-imc_session=${otherLayoutToken}` } })).json();
  const deleteOther = new FormData(); deleteOther.set('op', 'delete'); deleteOther.set('id', String(savedLayoutJson.id));
  check('another editor cannot list or delete a saved private layout', otherLayouts.layouts.length === 0 && (await fetch(BASE + '/api/admin/layouts', { method: 'POST', headers: { Cookie: `__Host-imc_session=${otherLayoutToken}`, Origin: BASE }, body: deleteOther })).status === 404);
  await page.locator('#insert-story-layout').click();
  const afterLayout = JSON.parse(await page.locator('#story-blocks').inputValue());
  const layoutWalk = (blocks) => blocks.flatMap((b) => [b, ...(b.content?.flatMap(layoutWalk) ?? [])]); const allLayoutNodes = layoutWalk(afterLayout);
  check('inserting a saved section structure preserves original content and generates all new IDs', afterLayout.length > JSON.parse(beforeLayout).length && new Set(allLayoutNodes.map((b) => b.id)).size === allLayoutNodes.length && JSON.stringify(afterLayout.slice(0, 2)) === beforeLayout);
  await page.locator('#blocks-undo').click(); check('saved layout insertion is one undo change', await page.locator('#story-blocks').inputValue() === beforeLayout);
  // Issue #353: a saved layout with a sized photo, inserted into a column, drops the size and alignment and still saves.
  const sizedForm = new FormData();
  sizedForm.set('op', 'save'); sizedForm.set('name', 'Synthetic sized photo'); sizedForm.set('blocks', JSON.stringify([{ id: 'a', type: 'image', placement: 'left', width: 40, linesDown: 2 }]));
  const sized = await (await fetch(BASE + '/api/admin/layouts', { method: 'POST', headers: { Cookie: `__Host-imc_session=${token}`, Origin: BASE }, body: sizedForm })).json();
  const columnId = JSON.parse(beforeLayout).find((b) => b.type === 'section').content[1][0].id;
  await page.locator(`[data-select-module="${columnId}"]`).click();
  await openTab(page, 'modules');
  await openGroupOf(page, '#saved-layout-name');
  // Saving a layout in the builder reads the list again, which brings in the one just made.
  await page.locator('#saved-layout-name').fill('Synthetic refresh');
  await page.locator('#save-story-layout').click();
  await page.waitForFunction((id) => [...document.getElementById('saved-layout-choice').options].some((o) => o.value === String(id)), sized.id);
  const deleteLayout = async (id, left) => {
    await page.locator('#saved-layout-choice').selectOption(String(id));
    await page.locator('#delete-story-layout').click();
    await page.waitForFunction((n) => document.getElementById('saved-layout-choice')?.options.length === n, left);
  };
  const refresh = await page.locator('#saved-layout-choice').inputValue();
  await page.locator('#saved-layout-choice').selectOption(String(sized.id));
  await page.locator('#insert-story-layout').click();
  const inColumnImage = JSON.parse(await page.locator('#story-blocks').inputValue()).find((b) => b.type === 'section').content[1].find((b) => b.type === 'image');
  check('a sized photo inserted into a column loses size, alignment and start line, and says so', inColumnImage && !inColumnImage.placement && !inColumnImage.width && !inColumnImage.linesDown && /size, alignment and start line were removed/.test(await page.locator('#module-status').textContent()), inColumnImage);
  const columnSave = page.waitForResponse((r) => r.url().endsWith('/save') && (r.request().postData() || '').includes(inColumnImage.id));
  await page.locator('#save-btn').click();
  check('the draft with that photo in a column saves', (await columnSave).status() === 200);
  const stored = JSON.parse(db.prepare('SELECT story_blocks FROM drafts WHERE id=?').get(Number(page.url().match(/drafts\/(\d+)/)[1])).story_blocks);
  check('and is stored in the column', stored.find((b) => b.type === 'section').content[1].some((b) => b.id === inColumnImage.id && !b.placement && !b.width));
  await page.locator('#blocks-undo').click(); check('that insert is one undo change', await page.locator('#story-blocks').inputValue() === beforeLayout);
  await openTab(page, 'modules');
  await openGroupOf(page, '#saved-layout-name');
  await deleteLayout(sized.id, 3);
  await deleteLayout(refresh, 2);
  await page.locator('#saved-layout-choice').selectOption(String(savedLayoutJson.id));
  await page.locator('#delete-story-layout').click(); await page.waitForFunction(() => document.getElementById('saved-layout-choice')?.options.length === 1);
  check('saved layout deletion persists without deleting story content', await page.locator('#story-blocks').inputValue() === beforeLayout && (await (await fetch(BASE + '/api/admin/layouts', { headers: { Cookie: `__Host-imc_session=${token}` } })).json()).layouts.length === 0);
  // Match the save that carries the post-undo blocks, not an earlier in-flight autosave.
  const sectionSave = page.waitForResponse((response) => response.url() === BASE + `/api/admin/drafts/${legacyId}/save` && response.request().method() === 'POST' && (response.request().postData() || '').includes(beforeLayout)); await page.locator('#save-btn').click(); assert.equal((await sectionSave).status(), 200); await settleSaves(page); await publishLegacy();
  for (const [width, columns] of [[1440, 2], [390, 1]]) { await publicPage.setViewportSize({ width, height: 1000 }); check(`section reads in ${columns} columns at ${width}px`, await publicPage.locator('.story-section').evaluate((el, n) => getComputedStyle(el).gridTemplateColumns.split(' ').length === n && el.textContent.indexOf('left column') < el.textContent.indexOf('right column') && document.documentElement.scrollWidth <= innerWidth, columns)); if (shots) await publicPage.screenshot({ path: path.join(shots, `story-sections-${width}.png`), fullPage: true }); }
  check('public selected-text formatting and finite alignment/spacing survive publish', await publicPage.locator('.story-section [data-align=center]').evaluate((el) => getComputedStyle(el).textAlign === 'center' && getComputedStyle(el).marginBlockStart === '40px' && el.querySelector('strong').textContent === 'left'));
  check('nested image appears once and section source order survives publishing', await publicPage.locator('article img').count() === 1 && await publicPage.locator('.story-section img').count() === 1);

  // An agent draft: opening the editor and moving around it must not touch it (no save on load), so a later agent update still lands (no 409).
  {
    const agentCreated = await post('/api/admin/drafts/new', new FormData());
    const agentId = Number(agentCreated.headers.get('location').split('/').pop());
    db.prepare("UPDATE drafts SET source='agent', status='new', title='Synthetic agent draft', body='Synthetic agent body text.', author='Staff Writer', section='news', area='conference', date=?, agent_note='Synthetic agent note.', updated_by=NULL WHERE id=?").run(new Date().toISOString().slice(0, 10), agentId);
    const snapshot = () => JSON.stringify(db.prepare('SELECT updated_at, status, updated_by, title, body FROM drafts WHERE id=?').get(agentId));
    const before = snapshot();
    const layoutKey = 'imc.storyEditor.layout.v1';
    const layoutAction = async (name) => { await page.locator('#ed-layout-button').click(); await page.getByRole('button', { name, exact: true }).click(); };
    const storedLayout = () => page.evaluate((key) => { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return 'unreadable'; } }, layoutKey);
    const sidebarBox = () => page.locator('.ed-sidebar').boundingBox();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(BASE + `/admin/drafts/${agentId}`);
    await page.evaluate((key) => localStorage.removeItem(key), layoutKey);
    await page.reload();
    await page.waitForLoadState('networkidle');
    check('an agent draft opens with its Markdown Body text editor in the canvas and Split into modules offered in the sidebar', await page.locator('#f-body').isVisible() && await page.locator('[data-split-modules]').isVisible() && await page.locator('#use-modules').isVisible() && await page.locator('[data-studio-tab=module]').isHidden());
    await openTab(page, 'settings');
    check('the agent note is under Story settings, in Submitter & notes', (await page.locator('#studio-panel-notes').innerText()).includes('Synthetic agent note.'));
    for (const tab of ['review', 'history', 'modules', 'settings']) await openTab(page, tab);
    await page.locator('#f-body').focus(); await page.locator('[data-studio-preview]').first().click(); await closePreview(page);
    await page.waitForTimeout(1500);
    check('opening an agent draft, switching tabs and opening Preview changes nothing (no save on load, same version, status and editor)', snapshot() === before);

    // The top bar: section nav, Publish, and the status chip.
    await page.locator('[data-editor-nav=settings]').click();
    check('the "Story settings" link opens that sidebar tab and is marked current', await page.locator('[data-studio-tab=settings]').getAttribute('aria-selected') === 'true' && await page.locator('[data-editor-nav=settings]').getAttribute('aria-current') === 'true' && !(await page.locator('[data-editor-nav=editor]').getAttribute('aria-current')));
    await page.locator('.ed-publish').click();
    check('Publish opens the Publishing tab and focuses the existing publish button without publishing', await page.locator('[data-studio-tab=review]').getAttribute('aria-selected') === 'true' && await page.evaluate(() => document.activeElement?.matches('#publish-form button')) && db.prepare('SELECT status FROM drafts WHERE id=?').get(agentId).status === 'new' && await page.locator('[data-editor-nav=review]').getAttribute('aria-current') === 'true');
    check('the status chip says New for a fresh agent draft', (await page.locator('[data-editor-chip]').innerText()) === 'New');

    // The layout menu and the movable sidebar.
    const defaultBox = await sidebarBox();
    check('the sidebar starts on the right, 340px wide, and the resize handle reports it', Math.abs(defaultBox.width - 340) < 2 && await page.locator('.editor-studio').getAttribute('data-side') === 'right' && await page.locator('#ed-resize').getAttribute('aria-valuenow') === '340' && await page.locator('#ed-resize').getAttribute('role') === 'separator' && await page.locator('#ed-resize').getAttribute('aria-orientation') === 'vertical');
    await page.locator('#ed-layout-button').click();
    check('Layout options is a button with aria-expanded that opens a labelled group', await page.locator('#ed-layout-button').getAttribute('aria-expanded') === 'true' && await page.locator('#ed-layout-menu').isVisible() && await page.locator('#ed-layout-menu').getAttribute('role') === 'group');
    await page.keyboard.press('Escape');
    check('Escape closes the layout menu and returns focus to its button', await page.locator('#ed-layout-menu').isHidden() && await page.locator('#ed-layout-button').getAttribute('aria-expanded') === 'false' && await page.evaluate(() => document.activeElement?.id === 'ed-layout-button'));
    await layoutAction('Sidebar wider');
    check('Sidebar wider adds one 40px step', Math.abs((await sidebarBox()).width - 380) < 2 && (await storedLayout()).width === 380);
    await layoutAction('Sidebar narrower'); await layoutAction('Sidebar narrower');
    check('Sidebar narrower removes steps', Math.abs((await sidebarBox()).width - 300) < 2);
    await page.locator('#ed-resize').focus();
    for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowRight');
    check('the resize handle stops at the 280px minimum, which disables Sidebar narrower', await page.locator('#ed-resize').getAttribute('aria-valuenow') === '280' && await page.locator('[data-layout-action=narrower]').isDisabled());
    await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft');
    check('arrow keys on the focused handle resize by 40px (Left widens a right-hand sidebar)', await page.locator('#ed-resize').getAttribute('aria-valuenow') === '360' && Math.abs((await sidebarBox()).width - 360) < 2);
    await page.keyboard.press('End');
    const maxNow = Number(await page.locator('#ed-resize').getAttribute('aria-valuenow'));
    const bodyWidth = (await page.locator('#ed-body').boundingBox()).width;
    check('the sidebar never takes more than half the body, and Sidebar wider is disabled at that limit', maxNow <= 560 && maxNow <= Math.floor(bodyWidth / 2) + 1 && await page.locator('[data-layout-action=wider]').isDisabled());
    await page.locator('#ed-resize').focus(); await page.keyboard.press('Home');
    await scrollSettled(page);
    const handleBox = await page.locator('#ed-resize').boundingBox();
    const dragY = Math.min(Math.max(300, handleBox.y + 20), handleBox.y + handleBox.height - 20); // a point of the handle that is inside the window
    await page.mouse.move(handleBox.x + handleBox.width / 2, dragY); await page.mouse.down(); await page.mouse.move(handleBox.x - 120, dragY, { steps: 5 }); await page.mouse.up();
    { const dragged = (await sidebarBox()).width; check('dragging the edge resizes the sidebar and remembers the width', dragged > 400 && dragged < 480 && Math.abs((await storedLayout()).width - dragged) < 2); }
    await layoutAction('Move sidebar to the left');
    const leftSide = await sidebarBox(), canvasLeft = await page.locator('.ed-canvas').boundingBox();
    check('Move sidebar to the left puts it before the canvas', leftSide.x < canvasLeft.x && await page.locator('.editor-studio').getAttribute('data-side') === 'left' && (await storedLayout()).side === 'left' && (await page.locator('[data-layout-action=side]').textContent()) === 'Move sidebar to the right');
    await page.screenshot({ path: path.join(shots || scratch, 'v4-sidebar-left-1280.png') });
    await layoutAction('Hide sidebar');
    check('Hide sidebar leaves a slim rail with Show sidebar and the canvas takes the width', await page.locator('.ed-sidebar').isHidden() && await page.locator('#ed-rail').isVisible() && await page.locator('#ed-rail').getByRole('button', { name: 'Show sidebar' }).isVisible() && (await storedLayout()).sidebarVisible === false);
    await page.reload();
    check('the layout (hidden, left) is remembered across a reload', await page.locator('.ed-sidebar').isHidden() && await page.locator('.editor-studio').getAttribute('data-side') === 'left');
    await page.locator('.ed-publish').click();
    check('Publish shows a hidden sidebar and focuses the publish button', await page.locator('.ed-sidebar').isVisible() && await page.evaluate(() => document.activeElement?.matches('#publish-form button')));
    await layoutAction('Reset layout');
    check('Reset layout restores the defaults and forgets the stored layout', await page.locator('.editor-studio').getAttribute('data-side') === 'right' && Math.abs((await sidebarBox()).width - 340) < 2 && (await storedLayout()) === null);
    for (const bad of ['{not json', '{"sidebarVisible":"yes","side":"up","width":"wide"}', '{"width":99999,"side":"left"}', 'null', '[]']) {
      await page.evaluate(([key, value]) => localStorage.setItem(key, value), [layoutKey, bad]);
      await page.reload();
      const width = Number(await page.locator('#ed-resize').getAttribute('aria-valuenow'));
      const side = await page.locator('.editor-studio').getAttribute('data-side');
      const expectedSide = bad.includes('"left"') ? 'left' : 'right';
      check(`a stored layout of ${bad.slice(0, 24)} falls back per part to a valid layout`, await page.locator('.ed-sidebar').isVisible() && side === expectedSide && width >= 280 && width <= 560 && (bad.includes('99999') ? width <= Math.floor(bodyWidth / 2) + 1 : width === 340));
    }
    await page.evaluate((key) => localStorage.removeItem(key), layoutKey);
    await page.reload();
    check('the Layout options menu items are all buttons and the hint mentions dragging and arrow keys', await page.locator('#ed-layout-button').click().then(() => page.locator('#ed-layout-menu button').count()) === 5 && (await page.locator('#ed-layout-menu .ed-hint').innerText()).includes('drag the sidebar') && (await page.locator('#ed-layout-menu .ed-hint').innerText()).includes('remembered in this browser'));
    await page.screenshot({ path: path.join(shots || scratch, 'v4-layout-menu-1280.png') });
    await page.keyboard.press('Escape');

    // Publishing: the problem list is live and links focus real controls; marker problems ignore code blocks.
    await page.goto(BASE + `/admin/drafts/${agentId}`);
    await openTab(page, 'review');
    check('with a complete draft the Publishing tab says there are no problems', await page.locator('.ed-ok').isVisible() && await page.locator('.ed-problems').isHidden());
    await page.locator('#f-title').fill('');
    check('clearing the headline shows "Headline is missing" in Publishing at once', await page.locator('[data-problem=title]').isVisible() && await page.locator('.ed-ok').isHidden());
    await page.locator('[data-problem=title] a').click();
    check('the problem link focuses the headline field in the canvas', await page.evaluate(() => document.activeElement?.id === 'f-title'));
    await page.locator('#f-title').fill('Synthetic agent draft');
    await openTab(page, 'review');
    check('...and the problem disappears when the headline is filled again', await page.locator('[data-problem=title]').isHidden() && await page.locator('.ed-ok').isVisible());
    await page.locator('#f-body').fill('Synthetic text.\n\n```\n{{photo 9}}\n```\n\n    {{photo 8}}\n\nMore text.');
    db.prepare('UPDATE drafts SET body=? WHERE id=?').run('Synthetic text.\n\n```\n{{photo 9}}\n```\n\n    {{photo 8}}\n\nMore text.', agentId);
    await page.goto(BASE + `/admin/drafts/${agentId}`); await openTab(page, 'review');
    check('marker-like lines inside fenced and indented code are not reported as problems', await page.locator('.ed-problems a', { hasText: 'marker' }).count() === 0);
    db.prepare('UPDATE drafts SET body=? WHERE id=?').run('Synthetic text.\n\n{{photo 9}}\n\nMore text.', agentId);
    await page.goto(BASE + `/admin/drafts/${agentId}`); await openTab(page, 'review');
    check('a live marker that matches no photo is reported, as a link to the story text', await page.locator('.ed-problems a', { hasText: 'marker' }).count() === 1);
    await page.locator('.ed-problems a', { hasText: 'marker' }).click();
    check('the marker problem focuses a control inside the Story card body, not its Collapse button', await page.evaluate(() => !!document.activeElement?.closest('#story-builder [data-card-body]') && !document.activeElement.matches('[data-card-toggle]')));
    db.prepare('UPDATE drafts SET body=?, updated_at=? WHERE id=?').run('Synthetic agent body text.', Number(JSON.parse(before).updated_at), agentId);
    check('44px targets in the top bar, canvas and sidebar', await page.evaluate(() => [...document.querySelectorAll('#ed-bar button, #ed-bar a, .ed-tab, .ed-problems a, .ed-sidebar button, .ed-insert, .ed-btn')].filter((el) => el.getBoundingClientRect().width > 0 && !el.closest('[hidden]')).every((el) => el.getBoundingClientRect().height >= 43.5)));
    await page.goto(BASE + `/admin/drafts/${agentId}`);
    check('sidebar tab panels and dots carry no stale status text (the dots are gone with the outline)', await page.locator('.ed-dot').count() === 0);

    // Keyboard: "/" focuses the module search for a module story; it types normally in fields.
    // No horizontal scroll at the five widths, on every sidebar tab.
    for (const width of [360, 768, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(BASE + `/admin/drafts/${agentId}`);
      const results = [];
      for (const tab of ['modules', 'settings', 'review', 'history']) { await openTab(page, tab); results.push(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)); }
      check(`no horizontal scroll at ${width}px on any sidebar tab of an agent draft`, results.every(Boolean));
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(BASE + `/admin/drafts/${agentId}`);
    await page.waitForTimeout(500);
    check('after all of that the agent draft is still untouched, so an agent update would still land', snapshot() === before);
  }

  // ---- Issue #150: wider canvas, one scroll, collapsible sidebar groups and canvas cards ----
  {
    const GROUPS_KEY = 'imc.storyEditor.groups.v1';
    const gcreated = await post('/api/admin/drafts/new', new FormData());
    const gid = Number(gcreated.headers.get('location').split('/').pop());
    const gdraft = () => db.prepare('SELECT * FROM drafts WHERE id=?').get(gid);
    const gform = new FormData();
    for (const [k, v] of Object.entries({ version: gdraft().updated_at, title: 'Synthetic groups story', dek: 'Synthetic summary.', author: 'Synthetic Editor', section: 'news', area: 'conference', date: new Date().toISOString().slice(0, 10), body: 'Synthetic groups body text.', photoLayout: 'twoUp', keyPointsPresent: '1', keyPoint0: 'Synthetic point' })) gform.set(k, String(v));
    assert.equal((await post(`/api/admin/drafts/${gid}/save`, gform)).status, 200);
    for (let i = 0; i < 2; i++) { const up = new FormData(); up.set('version', String(gdraft().updated_at)); up.set('op', 'upload'); up.set('photos', new Blob([png], { type: 'image/png' }), `g${i}.png`); await post(`/api/admin/drafts/${gid}/photos`, up); }
    const gurl = BASE + `/admin/drafts/${gid}`;
    const load = async (width = 1440, height = 1000, fresh = true) => {
      await page.setViewportSize({ width, height });
      await page.goto(gurl);
      if (fresh) { await page.evaluate((key) => { try { localStorage.removeItem(key); } catch {} }, GROUPS_KEY); await page.reload(); }
      await page.waitForSelector('.ed-tablist:not([hidden])');
    };
    const expanded = (selector) => page.locator(`${selector} > summary, ${selector} > .ed-card-head > [data-card-toggle]`).first().getAttribute('aria-expanded');
    const stored = () => page.evaluate((key) => { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return 'unreadable'; } }, GROUPS_KEY);
    const noHScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

    // 1. Wider canvas.
    for (const [width, minimum] of [[1280, 780], [1440, 920]]) {
      await load(width, 1000, false);
      const m = await page.evaluate(() => { const c = document.querySelector('.ed-canvas').getBoundingClientRect(), s = document.querySelector('.ed-sidebar').getBoundingClientRect(), step = document.querySelector('.ed-step').getBoundingClientRect(), main = getComputedStyle(document.querySelector('.admin-main')); return { canvas: c.width, sidebar: s.width, step: step.width, pad: main.paddingLeft, padR: main.paddingRight, gap: s.left - c.right }; });
      console.log(`canvas ${width}px: canvas ${m.canvas}px, sidebar ${m.sidebar}px, card ${m.step}px, padding ${m.pad}, gap ${m.gap}px`);
      check(`at ${width}px the canvas is at least ${minimum}px wide with the 340px sidebar shown`, m.canvas >= minimum && Math.abs(m.sidebar - 340) < 2);
      check(`at ${width}px the canvas cards use the full canvas width, the page padding is 16px and the gap around the canvas 16px`, Math.abs(m.step - m.canvas) < 1.5 && m.pad === '16px' && m.padR === '16px' && Math.abs(m.gap - 16) < 1.5);
    }
    await load(1024, 900, false);
    check('under 1280px the page padding and the gap are 12px', await page.evaluate(() => { const c = document.querySelector('.ed-canvas').getBoundingClientRect(), s = document.querySelector('.ed-sidebar').getBoundingClientRect(); return getComputedStyle(document.querySelector('.admin-main')).paddingLeft === '12px' && Math.abs(s.left - c.right - 12) < 1.5; }));
    for (const width of [360, 768, 1024, 1280, 1440]) { await load(width, 900, false); check(`no horizontal scroll at ${width}px with the groups in their default state`, await noHScroll()); }

    // 2. One scroll: the sidebar has no scroll area, sticks only while it fits, and keeps its tab row on top.
    await load(1440, 1000);
    await openTabRaw(page, 'history');
    check('a short sidebar (History) fits the window: sticky, sticking a gap below the top', await page.locator('.ed-sidebar').evaluate((el) => getComputedStyle(el).position === 'sticky' && Math.abs(parseFloat(el.style.top) - 16) < 1) && await page.locator('.editor-studio').getAttribute('data-sidebar-fits') === 'true');
    await openTab(page, 'settings');
    await expandAll(page.locator('[data-studio-panel=settings] > fieldset > details > summary[aria-expanded=false]:visible'));
    await page.setViewportSize({ width: 1440, height: 600 });
    await page.waitForFunction(() => document.querySelector('.editor-studio').dataset.sidebarFits === 'false');
    const overflow = await page.evaluate(() => [document.querySelector('.ed-sidebar'), ...document.querySelectorAll('.ed-tabpanel')].map((el) => { const style = getComputedStyle(el); return { y: style.overflowY, fits: el.scrollHeight <= el.clientHeight + 1 }; }));
    check('the sidebar and its panels have no overflow scroll area', overflow.every((o) => !['auto', 'scroll'].includes(o.y) && o.fits));
    check('a sidebar taller than the window stays sticky but with a negative top, so it can stick by its bottom', await page.locator('.ed-sidebar').evaluate((el) => getComputedStyle(el).position === 'sticky' && parseFloat(el.style.top) < 0));
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const topBefore = await page.locator('.ed-sidebar').evaluate((el) => el.getBoundingClientRect().top);
    await page.evaluate(() => window.scrollTo({ top: 300, behavior: 'instant' }));
    const topAfter = await page.locator('.ed-sidebar').evaluate((el) => el.getBoundingClientRect().top);
    check('...and scrolls with the page (one scrollbar)', topBefore - topAfter > 250 && await page.evaluate(() => document.scrollingElement.scrollHeight > innerHeight));
    check('the sidebar tab row stays visible at the top while the page scrolls', await page.locator('.ed-tablist').evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= -1 && r.top <= 2 && r.height > 0; }));
    await page.evaluate(() => window.scrollTo({ top: document.scrollingElement.scrollHeight, behavior: 'instant' }));
    await scrollSettled(page);
    await openTabRaw(page, 'history'); await scrollSettled(page);
    check('scrolled to the bottom, switching to another tab keeps its heading in the window', await page.locator('[data-studio-panel=history] .ed-panel-title').evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }));
    await openTabRaw(page, 'settings'); await scrollSettled(page);
    check('...and so does switching back to a long tab', await page.locator('[data-studio-panel=settings] .ed-panel-title').evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }));
    // Taller than the sidebar with every Settings section open, however many sections there are.
    await page.setViewportSize({ width: 1440, height: await page.locator('.ed-sidebar').evaluate((el) => el.scrollHeight) + 200 });
    await page.waitForFunction(() => document.querySelector('.editor-studio').dataset.sidebarFits === 'true');
    check('the sidebar sticks a gap below the top again when the window is tall enough', await page.locator('.ed-sidebar').evaluate((el) => Math.abs(parseFloat(el.style.top) - 16) < 1));

    // 3. Settings groups: defaults, toggle, keyboard, persistence.
    await load();
    await openTabRaw(page, 'settings');
    const settingsGroups = ['placement', 'design', 'byline', 'church', 'announcement', 'newsletter', 'search']; // Search and sharing came with issue #263
    const shownGroups = await page.evaluate(() => [...document.querySelectorAll('[data-studio-panel=settings] > fieldset > details[data-group]')].map((d) => d.dataset.group + ':' + d.querySelector(':scope > summary').getAttribute('aria-expanded') + ':' + (d.querySelector(':scope > summary').getBoundingClientRect().height >= 43.5 || d.hidden)).join());
    check(`the Settings tab has its sections, the first open and the rest closed, each a 44px disclosure with aria-expanded (${shownGroups})`, shownGroups === settingsGroups.map((g, i) => `${g}:${i === 0}:true`).join());
    check('the Announcement section is hidden for a plain story, and the notes section is absent without a submitter', await page.locator('[data-announcement-group]').isHidden() && await page.locator('#studio-panel-notes').count() === 0);
    check('a field in a closed section is not shown', await page.locator('#f-author').isHidden());
    await page.locator('[data-group=byline] > summary').click();
    check('clicking a section header opens it, flips aria-expanded and shows its fields', await expanded('[data-group=byline]') === 'true' && await page.locator('#f-author').isVisible());
    check('the choice is remembered under the groups key, per tab', (await stored())?.settings?.byline === true);
    await page.locator('[data-group=byline] > summary').focus();
    await page.keyboard.press('Enter');
    check('Enter on a focused header closes the section', await expanded('[data-group=byline]') === 'false' && await page.locator('#f-author').isHidden());
    await page.keyboard.press('Space');
    check('Space opens it again', await expanded('[data-group=byline]') === 'true' && await page.locator('#f-author').isVisible());
    await page.locator('[data-group=placement] > summary').click();
    await page.reload(); await page.waitForSelector('.ed-tablist:not([hidden])'); await openTabRaw(page, 'settings');
    check('open and closed sections are restored after a reload (Byline open, the first section closed again)', await expanded('[data-group=byline]') === 'true' && await expanded('[data-group=placement]') === 'false' && await expanded('[data-group=church]') === 'false');
    for (const bad of ['{not json', 'null', '[]', '{"settings":"x","modules":{"writing":"no"}}']) {
      await page.evaluate(([key, value]) => localStorage.setItem(key, value), [GROUPS_KEY, bad]);
      await page.reload(); await page.waitForSelector('.ed-tablist:not([hidden])'); await openTabRaw(page, 'settings');
      check(`a stored value of ${bad.slice(0, 18)} is ignored: the first section is open, the others closed`, await expanded('[data-group=placement]') === 'true' && await expanded('[data-group=byline]') === 'false');
    }
    // An announcement draft shows its section; changing the type shows or hides it.
    await load();
    await openTabRaw(page, 'settings');
    await page.locator('input[name=announcementKind][value=event]').check();
    check('choosing Event shows the Announcement section, choosing Story hides it again', await page.locator('[data-announcement-group]').isVisible() && (await page.locator('input[name=announcementKind][value=story]').check(), await page.locator('[data-announcement-group]').isHidden()));

    // Type control (issue #154): one segmented group of radios, live back link, event date focus and problem, confirm before clearing.
    await load();
    const typeBoxes = await page.locator('[data-type-control] .ed-seg-opt').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
    check('the Type control is a three-way radio group at the top of Story details, 44px or taller, and replaces the select', typeBoxes.length === 3 && typeBoxes.every((h) => h >= 44) && await page.locator('[name=announcementKind]').count() === 3 && await page.locator('select[name=announcementKind]').count() === 0 && await page.locator('#ed-details-body > fieldset:first-child[data-type-control]').count() === 1);
    check('a story starts with Story selected, the Announcement group hidden and the back link saying Stories', await page.locator('input[name=announcementKind][value=story]').isChecked() && await page.locator('[data-announcement-group]').isHidden() && (await page.locator('[data-kind-back]').textContent()).includes('Stories'));
    const saveNow = async () => { await page.locator('#save-btn:visible, #mobile-save-btn:visible').first().click(); await page.waitForFunction(() => /Last saved/.test(document.getElementById('save-status')?.textContent || ''), null, { timeout: 8000 }).catch(() => {}); await sleep(300); };
    const revisions = () => db.prepare('SELECT COUNT(*) n FROM draft_revisions WHERE draft_id=?').get(gid).n;
    await page.locator('label.ed-seg-opt', { hasText: 'Event' }).click();
    check('choosing Event opens Settings, focuses the event date, and updates the back link', await page.evaluate(() => document.activeElement?.getAttribute('name')) === 'eventDate' && await page.locator('[data-announcement-group]').isVisible() && (await page.locator('[data-kind-back]').textContent()).includes('Events') && (await page.locator('[data-kind-back]').getAttribute('href')) === '/admin/events');
    const evProblem = () => page.locator('[data-problem=eventDate]').evaluate((el) => !el.hidden);
    check('an Event with no date shows the "Event date is missing" problem until a date is set', await evProblem() && (await page.locator('[name=eventDate]').fill('2027-05-05'), !(await evProblem())));
    await page.locator('label.ed-seg-opt', { hasText: 'Announcement' }).click();
    check('Event to Announcement keeps the details and updates the label with no confirmation', await page.locator('[name=eventDate]').inputValue() === '2027-05-05' && (await page.locator('[data-kind-back]').textContent()).includes('Announcements'));
    await page.locator('[name=eventLocation]').fill('Synthetic Hall');
    await saveNow();
    check('the Announcement type with its details is saved', JSON.parse(gdraft().announcement || 'null')?.kind === 'announcement' && JSON.parse(gdraft().announcement).location === 'Synthetic Hall', String(gdraft().announcement));
    page.removeAllListeners('dialog');
    let asked = '';
    page.once('dialog', (d) => { asked = d.message(); void d.dismiss(); });
    await page.locator('label.ed-seg-opt', { hasText: 'Story' }).click();
    check('choosing Story asks first (event date, location, links and video); Cancel keeps the type and every detail', /cleared/.test(asked) && /date/.test(asked) && await page.locator('input[name=announcementKind][value=announcement]').isChecked() && await page.locator('[name=eventLocation]').inputValue() === 'Synthetic Hall' && await page.locator('[data-announcement-group]').isVisible());
    check('after Cancel focus returns to the restored radio', await page.evaluate(() => document.activeElement?.getAttribute('value')) === 'announcement');
    await saveNow();
    check('after Cancel the saved row still has the announcement', JSON.parse(gdraft().announcement || 'null')?.kind === 'announcement' && JSON.parse(gdraft().announcement).location === 'Synthetic Hall');
    const revBeforeOk = revisions();
    page.on('dialog', (d) => d.accept());
    await page.locator('label.ed-seg-opt', { hasText: 'Story' }).click();
    await saveNow();
    check('after OK the saved row has no announcement and a new revision holds the previous state', gdraft().announcement === null && revisions() === revBeforeOk + 1, `${gdraft().announcement} ${revBeforeOk} ${revisions()}`);
    check('OK clears the event details, hides the group and goes back to Stories', await page.locator('input[name=announcementKind][value=story]').isChecked() && await page.locator('[name=eventLocation]').inputValue() === '' && await page.locator('[name=eventDate]').inputValue() === '' && await page.locator('[data-announcement-group]').isHidden() && (await page.locator('[data-kind-back]').textContent()).includes('Stories'));

    // Keyboard: arrow keys move through the radio group natively; the checked segment is visible in forced-colors mode.
    await load();
    await page.locator('input[name=announcementKind][value=story]').focus();
    await page.keyboard.press('ArrowRight');
    check('ArrowRight on the Type group moves to Announcement (native radio keyboard behaviour)', await page.locator('input[name=announcementKind][value=announcement]').isChecked() && await page.locator('[data-announcement-group]').evaluate((el) => !el.hidden));
    await page.keyboard.press('ArrowLeft');
    check('ArrowLeft returns to Story through the confirmation when details exist or none, and the group follows', await page.locator('input[name=announcementKind][value=story]').isChecked() && await page.locator('[data-announcement-group]').isHidden());
    await page.emulateMedia({ forcedColors: 'active' });
    const segLook = await page.evaluate(() => Array.from(document.querySelectorAll('.ed-seg-opt')).map((l) => { const c = getComputedStyle(l.querySelector('span')); return `${c.backgroundColor}|${c.color}|${c.textDecorationLine}`; }));
    check('in forced-colors mode the checked segment differs from the others (fill, text and underline)', segLook.length === 3 && segLook[0] !== segLook[1] && segLook[1] === segLook[2] && /underline/.test(segLook[0]) && !/underline/.test(segLook[1]), JSON.stringify(segLook));
    await page.emulateMedia({ forcedColors: 'none' });

    // 4. Module library groups.
    await splitModules(page);
    await openTabRaw(page, 'modules');
    check('the Modules tab lists the library in four groups, the first open', await page.evaluate(() => [...document.querySelectorAll('details[data-library-group]')].map((d) => d.dataset.libraryGroup + ':' + d.querySelector(':scope > summary').getAttribute('aria-expanded')).join()) === 'writing:true,media:false,layout:false,actions:false' && await page.locator('[data-add-module="text"]').isVisible() && await page.locator('[data-add-module="video"]').isHidden());
    await page.locator('#module-library-search').fill('video');
    check('a search that matches opens the group with the hit and hides the empty groups', await expanded('[data-library-group=media]') === 'true' && await page.locator('[data-add-module="video"]').isVisible() && await page.locator('[data-library-group=writing]').isHidden() && await page.locator('[data-library-group=layout]').isHidden());
    check('the search does not remember the groups it opened', (await stored())?.modules?.media === undefined);
    await page.locator('#module-library-reset').click();
    check('clearing the search puts the groups back as they were', await expanded('[data-library-group=media]') === 'false' && await expanded('[data-library-group=writing]') === 'true' && await page.locator('[data-library-group=layout]').isVisible());
    check('the Modules tab is search first, then the groups, then a closed "More" group holding Customize quick access and Use Markdown', await page.evaluate(() => { const search = document.getElementById('module-library-search').getBoundingClientRect().bottom, first = document.querySelector('details[data-library-group]').getBoundingClientRect().top, more = document.querySelector('[data-group=more]'); return first - search < 90 && !document.querySelector('[data-group=more]').open && more.querySelector('.sb-library-preferences') && more.querySelector('#use-markdown') && !document.body.textContent.includes('Browse modules') && [...document.querySelectorAll('details[data-library-group]')].every((d) => d.getBoundingClientRect().top < more.getBoundingClientRect().top); }));
    for (const [width, maxHeight] of [[1440, 90], [1280, 90], [1024, 150]]) {
      await page.setViewportSize({ width, height: 1000 });
      check(`the editor top bar is ${width >= 1280 ? 'one row' : 'at most two rows'} at ${width}px (module story, undo and redo shown)`, await page.locator('#ed-bar').evaluate((el, max) => el.getBoundingClientRect().height < max, maxHeight));
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    check('undo and redo are 44px icon buttons with a name and a tooltip, and the headline carries its full title', await page.evaluate(() => ['blocks-undo', 'blocks-redo'].every((id) => { const b = document.getElementById(id), r = b.getBoundingClientRect(); return r.width >= 43.5 && r.height >= 43.5 && b.getAttribute('aria-label') === b.title && /module change$/.test(b.title); }) && document.querySelector('.ed-headline').title === document.querySelector('.ed-headline').textContent));
    check('every module card and library item is easy to target (stable data attributes, one element each)', await page.locator('#module-outline > li[data-module-card][data-module-id][data-module-type]').count() === await page.locator('#module-outline > li[data-module-id]').count() && await page.locator('[data-library-item]').count() === 16 && await page.locator('[data-add-module]').count() === 16);

    // 5. Canvas cards.
    await load();
    check('Story details keeps the headline and summary, and the key points row is open because a point is set', await page.locator('#f-title').isVisible() && await page.locator('input[name=dek]').isVisible() && await page.locator('[data-group=keypoints] > summary').innerText() === 'Key points (1)' && await expanded('[data-group=keypoints]') === 'true' && await page.locator('input[name=keyPoint0]').isVisible());
    await page.locator('[data-group=keypoints] > summary').click();
    check('the key points row collapses by its header, and its inputs stay in the form', await page.locator('input[name=keyPoint0]').isHidden() && await page.locator('input[name=keyPoint0]').evaluate((el) => el.form?.id === 'draft-form'));
    check('the photos are a thumbnail strip in one row, with Up, Down and Drag on each thumbnail', await page.evaluate(() => { const tiles = [...document.querySelectorAll('.ed-photo')]; return tiles.length === 2 && Math.abs(tiles[0].getBoundingClientRect().top - tiles[1].getBoundingClientRect().top) < 2 && tiles.every((t) => t.querySelector('.ed-photo-thumb img') && t.querySelector('[data-photo-handle]') && t.querySelector('button[value^="up:"]') && t.querySelector('button[value^="down:"]')); }));
    check('caption, description, crop and replace are in a per-photo disclosure, closed at first', await page.locator('.ed-photo').first().locator('details.ed-photo-more').getAttribute('open') === null && await page.locator('input[name$="_caption"]').first().isHidden() && await page.locator('.ph-replace').first().isHidden());
    await page.locator('.ed-photo').first().locator('details.ed-photo-more > summary').click();
    check('opening a photo shows its caption, alt text, crop and Replace controls', await page.locator('.ed-photo').first().locator('input[name$="_caption"]').isVisible() && await page.locator('.ed-photo').first().locator('input[name$="_alt"]').isVisible() && await page.locator('.ed-photo').first().locator('.ph-replace summary').isVisible());
    check('the photo layout picker is a collapsible "Photo layout: Two up" row', await page.locator('[data-group=photo-layout] > summary').innerText() === 'Photo layout: Two up' && await expanded('[data-group=photo-layout]') === 'false' && await page.locator('input[name=photoLayout]').first().isHidden());
    await page.locator('[data-group=photo-layout] > summary').click();
    await page.locator('input[name=photoLayout][value=stack]').check({ force: true });
    check('the layout name in the row follows the choice', await page.locator('[data-group=photo-layout] > summary').innerText() === 'Photo layout: ' + await page.locator('input[name=photoLayout][value=stack]').locator('xpath=..').locator('.lay-name').innerText());
    await page.locator('#photos [data-card-toggle]').click();
    check('a step card collapses from its header and shows a one-line summary', await expanded('[data-group=photos]') === 'false' && await page.locator('[data-card-summary=photos]').isVisible() && /^2 photos · /.test(await page.locator('[data-card-summary=photos]').innerText()) && await page.locator('.ed-photos').isHidden());
    await page.locator('#ed-details [data-card-toggle]').click();
    check('the Story details card collapses too, summarising the headline', await page.locator('[data-card-summary=details]').innerText() === 'Synthetic groups story · 1 key point' && await page.locator('#f-title').isHidden());
    check('card state is remembered with the groups key (canvas scope) and survives a reload', (await stored())?.canvas?.photos === false && (await (async () => { await page.reload(); await page.waitForSelector('.ed-tablist:not([hidden])'); return expanded('[data-group=photos]'); })()) === 'false' && await expanded('[data-group=details]') === 'false' && await expanded('[data-group=story]') === 'true');

    // 6. A problem link opens the collapsed group or card that holds the field, then focuses it.
    await openTabRaw(page, 'settings');
    check('the Byline section is closed (the first section is open, it was left that way)', await expanded('[data-group=placement]') === 'true');
    await page.locator('[data-group=byline] > summary').click(); await page.locator('#f-author').fill('');
    await page.locator('[data-group=byline] > summary').click();
    check('with Byline closed and the author cleared, the field is hidden', await page.locator('#f-author').isHidden());
    await openTabRaw(page, 'review');
    check('the Publish tab problems list stays open (not in a collapsible group) and shows the author problem', await page.locator('.ed-problems').evaluate((el) => !el.closest('details')) && await page.locator('[data-problem=author]').isVisible());
    await page.locator('[data-problem=author] a').click();
    check('the author problem link opens the closed section and focuses the field', await expanded('[data-group=byline]') === 'true' && await page.evaluate(() => document.activeElement?.id === 'f-author'));
    await page.locator('#f-author').fill('Synthetic Editor');
    await load(1440, 1000, false);
    check('the Story details card is still closed from before the reload', await expanded('[data-group=details]') === 'false');
    await page.locator('#ed-details [data-card-toggle]').click();
    await page.locator('#f-title').fill('');
    await page.locator('#ed-details [data-card-toggle]').click();
    await openTabRaw(page, 'review');
    await page.locator('[data-problem=title] a').click();
    check('a problem in a collapsed card opens the card and focuses the headline', await expanded('[data-group=details]') === 'true' && await page.evaluate(() => document.activeElement?.id === 'f-title'));
    await page.locator('#f-title').fill('Synthetic groups story');

    // 7. Publish tab: Publish stays visible; schedule and reject are collapsible sections.
    await openTabRaw(page, 'review');
    check('Publish stays visible while the schedule and reject sections start closed', await page.locator('#publish-form button').isVisible() && await expanded('#studio-schedule') === 'false' && await expanded('#reject-details') === 'false' && await page.locator('#schedule-form').isHidden() && await page.locator('#reject-form').isHidden());
    await page.locator('#studio-schedule > summary').click();
    check('opening the schedule section shows its form', await page.locator('#schedule-form').isVisible() && (await stored())?.review?.schedule === true);

    // 7b. Review round: collapsed Story card, find-in-page, validation, key points, save problems, descriptions badge.
    {
      const ecreated = await post('/api/admin/drafts/new', new FormData());
      const eid = Number(ecreated.headers.get('location').split('/').pop());
      const eurl = BASE + `/admin/drafts/${eid}`;
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.goto(eurl);
      await page.evaluate((key) => { try { localStorage.removeItem(key); } catch {} }, GROUPS_KEY);
      await page.reload(); await page.waitForSelector('.ed-tablist:not([hidden])');
      check('a module story with one module says "1 module"', await page.locator('[data-card-summary=story]').evaluate((el) => el.textContent.trim()) === '1 module');
      await page.locator('#story-builder [data-card-toggle]').click();
      check('the Story card collapses by a 44px disclosure button named Expand Story, with aria-expanded', await expanded('#story-builder') === 'false' && await page.locator('#story-builder [data-card-toggle]').evaluate((b) => b.getBoundingClientRect().height >= 43.5 && /^Expand Story/.test(b.textContent)) && await page.locator('#module-outline').isHidden());
      check('a card heading sits outside any button or summary', await page.locator('#ed-story-heading').evaluate((h) => !h.closest('button, summary, a')) && await page.locator('#story-builder').getAttribute('aria-labelledby') === 'ed-story-heading');
      await openTabRaw(page, 'review');
      await page.locator('[data-problem=body] a').click();
      check('the "Story text is missing" link opens the collapsed Story card and focuses inside it', await expanded('#story-builder') === 'true' && await page.evaluate(() => !!document.activeElement?.closest('[data-card-body]') && !document.activeElement.matches('[data-card-toggle]') && document.activeElement.matches('input,textarea,select,button')));
      await page.locator('#story-builder [data-card-toggle]').click();
      const foundState = await page.locator('#story-builder [data-card-body]').evaluate((b) => { const f = b.querySelector('input:not([type=hidden]),textarea,select,button'); if (f) f.focus(); return { display: getComputedStyle(b).display, height: b.getBoundingClientRect().height, focused: !!f && document.activeElement === f }; });
      check('a collapsed card body takes no space and cannot take focus, but is not display:none (so find-in-page can reach it)', foundState.display !== 'none' && foundState.height < 1 && !foundState.focused);
      check('a collapsed card stays findable (hidden=until-found) and opens on beforematch without being remembered as the choice', await page.locator('#story-builder [data-card-body]').getAttribute('hidden') === 'until-found' && await page.evaluate(() => { document.querySelector('#story-builder [data-card-body]').dispatchEvent(new Event('beforematch')); return true; }) && await expanded('#story-builder') === 'true' && (await stored())?.canvas?.story === false);
      check('the sticky tab row height is published for scroll margins', await page.evaluate(() => { const h = parseFloat(document.querySelector('.editor-studio').style.getPropertyValue('--ed-tabs-h')); return h > 0 && Math.abs(h - document.querySelector('.ed-tablist').getBoundingClientRect().height) < 1; }));
      await openTabRaw(page, 'settings');
      await page.evaluate(() => document.getElementById('studio-schedule').scrollIntoView());
      await page.evaluate(() => { document.getElementById('schedule-form').requestSubmit(); });
      check('a field that fails the browser\'s own validation switches to its sidebar tab and opens its collapsed group (the schedule time)', await page.locator('[data-studio-tab=review]').getAttribute('aria-selected') === 'true' && await expanded('#studio-schedule') === 'true');
      await openTabRaw(page, 'settings');
      await page.evaluate(() => { document.querySelector('[data-group=church]').open = true; }); // what the browser\'s find-in-page does
      await page.waitForTimeout(300);
      check('a section opened by something other than the editor is shown open but not remembered', await expanded('[data-group=church]') === 'true' && (await stored())?.settings?.church === undefined);
      await page.goto(eurl + '?e=save_invalid'); await page.waitForSelector('.ed-tablist:not([hidden])');
      check('after a field problem on save the Key points row opens even with no key points set', await expanded('[data-group=keypoints]') === 'true');

      await load();
      check('a thumbnail without a description says so', await page.locator('[data-photo-noalt]:visible').count() === 2 && await page.locator('.ph-handle').first().evaluate((el) => getComputedStyle(el).whiteSpace === 'nowrap'));
      await page.locator('.ed-photo').first().locator('details.ed-photo-more > summary').click();
      await page.locator('.ed-photo').first().locator('input[name$="_alt"]').fill('Synthetic description');
      check('...and the badge goes away as soon as a description is typed', await page.locator('[data-photo-noalt]:visible').count() === 1);
      await page.locator('#ed-resize').focus(); await page.keyboard.press('Home');
      check('at the narrowest sidebar (280px) the tab row does not scroll sideways', await page.evaluate(() => { const t = document.querySelector('.ed-tablist'); return Math.round(document.querySelector('.ed-sidebar').getBoundingClientRect().width) === 280 && t.scrollWidth <= t.clientWidth + 1; }));
      await page.evaluate(() => { try { localStorage.removeItem('imc.storyEditor.layout.v1'); } catch {} });
      await load(1440, 1000, false);
      // A failed save is shown in full under the headline.
      const failure = 'Synthetic problem: the story could not be saved because this long made-up message needs to stay fully readable on one screen.';
      await page.route('**/api/admin/drafts/*/save', (route) => route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ ok: false, error: failure }) }));
      await page.locator('#f-title').fill('Synthetic groups story, edited');
      await page.locator('#save-btn').click();
      await page.waitForFunction(() => document.getElementById('save-status').dataset.bad === 'true');
      check('a failed save\'s message is fully visible (wrapped, not cut) and mirrored into its title', await page.evaluate((text) => { const el = document.getElementById('save-status'), r = el.getBoundingClientRect(); return el.textContent === text && el.title === text && getComputedStyle(el).whiteSpace === 'normal' && el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 && r.width > 100 && r.left >= 0 && r.right <= innerWidth; }, failure));
      await page.unroute('**/api/admin/drafts/*/save');
      await page.locator('#f-title').fill('Synthetic groups story');
    }

    // 8. Axe on the redesigned tabs.
    if (axePath && fs.existsSync(axePath)) {
      await load(1440, 1000, false);
      await page.addScriptTag({ path: axePath });
      for (const tab of ['modules', 'settings', 'review']) {
        await openTabRaw(page, tab);
        const result = await page.evaluate(async () => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } }));
        check(`the ${tab} tab with collapsible groups passes axe WCAG A/AA checks`, result.violations.length === 0, JSON.stringify(result.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])));
      }
    }

    // 9. Without JavaScript every group is open and Save still stores a sidebar field.
    const plainGroups = await context.browser().newContext({ viewport: { width: 1280, height: 900 }, javaScriptEnabled: false });
    await plainGroups.addCookies(await context.cookies());
    const noJs = await plainGroups.newPage();
    await noJs.goto(gurl);
    check('without JavaScript every group and card is open and every sidebar field is visible', await noJs.locator('details[data-group]:not([open])').count() === 0 && await noJs.locator('#f-author').isVisible() && await noJs.locator('input[name=church]').isVisible() && await noJs.locator('#schedule-form').isVisible() && await noJs.locator('input[name=keyPoint0]').isVisible());
    await noJs.locator('input[name=church]').fill('Synthetic Church Name');
    await Promise.all([noJs.waitForURL(/[?&]n=saved/, { timeout: 30000 }), noJs.locator('#save-btn').click()]);
    check('without JavaScript Save stores a field from a collapsible sidebar section (church)', gdraft().church === 'Synthetic Church Name');
    await plainGroups.close();
    await page.setViewportSize({ width: 1440, height: 1000 });
  }

  // Split into modules and back: the pressed button disappears, so focus must move on, and sidebar-only fields must save (autosave, and natively without JavaScript).
  {
    legacyId = await createLegacy(); await saveLegacy('one');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(BASE + `/admin/drafts/${legacyId}`);
    await page.locator('[data-split-modules]').click();
    check('after the canvas Split into modules button, Module settings opens with focus on the first module field', await page.locator('[data-studio-tab=module]').getAttribute('aria-selected') === 'true' && await page.evaluate(() => !!document.activeElement?.closest('#module-fields')));
    await openTab(page, 'modules');
    await page.locator('#use-markdown').click();
    check('after Switch to Markdown, focus moves to the Markdown text field', await page.evaluate(() => document.activeElement?.id === 'f-body'));
    await page.locator('#blocks-undo').click();
    await page.locator('#blocks-undo').click().catch(() => {});
    // Autosave of a field that only exists in the sidebar (Author title), without pressing Save.
    legacyId = await createLegacy(); await saveLegacy('one');
    await page.goto(BASE + `/admin/drafts/${legacyId}`);
    await openTab(page, 'settings');
    await page.locator('input[name=authorTitle]').fill('Synthetic Director');
    await page.locator('input[name=newsletterPosition]').fill('3');
    await page.waitForFunction(() => /Last saved \d/.test(document.getElementById('save-status').textContent), null, { timeout: 30000 }).catch(() => {});
    for (let i = 0; i < 60 && legacyDraft().author_title !== 'Synthetic Director'; i++) await page.waitForTimeout(500);
    check('autosave stores a change made only in the sidebar Story settings', legacyDraft().author_title === 'Synthetic Director');
    // No JavaScript: a sidebar field and a canvas field both submit with the native Save.
    const plain = await context.browser().newContext({ viewport: { width: 1280, height: 900 }, javaScriptEnabled: false });
    await plain.addCookies(await context.cookies());
    const plainPage = await plain.newPage();
    await plainPage.goto(BASE + `/admin/drafts/${legacyId}`);
    check('without JavaScript every Story settings, Publishing and History panel is shown and the JavaScript-only parts are not', await plainPage.locator('#studio-panel-settings').isVisible() && await plainPage.locator('#studio-panel-review').isVisible() && await plainPage.locator('#studio-panel-history').isVisible() && await plainPage.locator('#studio-panel-modules').isHidden());
    await plainPage.locator('input[name=author]').fill('Synthetic Plain Author');
    await plainPage.locator('input[name=title]').fill('Synthetic plain title');
    await Promise.all([plainPage.waitForURL(/[?&]n=saved/, { timeout: 30000 }), plainPage.locator('#save-btn').click()]);
    check('without JavaScript a sidebar field (author) and a canvas field (title) both save with the native Save', legacyDraft().author === 'Synthetic Plain Author' && legacyDraft().title === 'Synthetic plain title');
    // Issue #148: the native Save lands back on the editor with the saved notice, not on a JSON page.
    check('without JavaScript the native Save returns to the editor at ?n=saved and shows "Changes saved."', new URL(plainPage.url()).pathname === `/admin/drafts/${legacyId}` && await plainPage.locator('form#draft-form').count() === 1 && await plainPage.locator('p.admin-ok[role=status]', { hasText: 'Changes saved.' }).isVisible());
    // A version conflict (the draft changed since this page loaded) comes back to the same editor with the conflict text.
    await plainPage.locator('input[name=title]').fill('Synthetic stale plain title');
    db.prepare("UPDATE drafts SET updated_at = updated_at + 5 WHERE id = ?").run(legacyId);
    await Promise.all([plainPage.waitForURL(/[?&]e=conflict/, { timeout: 30000 }), plainPage.locator('#save-btn').click()]);
    check('without JavaScript a stale Save returns to the editor with the conflict error and saves nothing', new URL(plainPage.url()).pathname === `/admin/drafts/${legacyId}` && await plainPage.locator('p.admin-error[role=alert]:not([hidden])', { hasText: 'Someone else changed this draft' }).isVisible() && legacyDraft().title === 'Synthetic plain title');
    await plain.close();
  }

  // Saved history must survive a reload and save unsaved edits before restoring.
  legacyId = await createLegacy();
  const revisionBaseline = 'Synthetic saved revision baseline.';
  await saveLegacy('one', revisionBaseline);
  await page.goto(BASE + `/admin/drafts/${legacyId}`);
  await page.locator('#f-body').fill('Synthetic newer saved text.');
  const revisionSave = page.waitForResponse((r) => r.url() === BASE + `/api/admin/drafts/${legacyId}/save` && r.request().method() === 'POST');
  await page.locator('#save-btn').click(); assert.equal((await revisionSave).status(), 200);
  const revisionTarget = db.prepare('SELECT id FROM draft_revisions WHERE draft_id=? AND json_extract(payload,\'$.fields.body\')=? ORDER BY id DESC LIMIT 1').get(legacyId, revisionBaseline).id;
  await page.reload();
  await page.locator('#f-body').fill('Synthetic unsaved edits preserved before restore.');
  await page.locator('[data-studio-tab=history]').click();
  await page.waitForFunction((id) => [...document.getElementById('draft-revision-choice').options].some((o) => o.value === String(id)), revisionTarget);
  await page.locator('#draft-revision-choice').selectOption(String(revisionTarget));
  if (axePath) {
    await page.addScriptTag({ path: axePath });
    const historyAxe = await page.evaluate(async () => axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } }));
    check('open revision history passes axe WCAG A/AA checks', historyAxe.violations.length === 0);
  }
  let releaseRestore;
  const restoreGate = new Promise((resolve) => { releaseRestore = resolve; });
  let restoreRequests = 0;
  const restoreUrl = BASE + `/api/admin/drafts/${legacyId}/revisions`;
  const holdRestore = async (route) => {
    if (route.request().method() === 'POST' && ++restoreRequests === 1) {
      await restoreGate;
      return route.fulfill({ status: 503, json: { ok: false, error: 'Synthetic restore unavailable.' } });
    }
    return route.continue();
  };
  await page.route(restoreUrl, holdRestore);
  await page.locator('#restore-draft-revision').click();
  await page.waitForFunction(() => document.querySelector('.editor-studio').inert);
  check('pending restore disables draft editing and all workspace actions after flushing saves', await page.locator('#draft-form > fieldset').evaluate((el) => el.disabled) && await page.locator('#f-body').isDisabled() && await page.locator('#restore-draft-revision').isDisabled() && legacyDraft().body === 'Synthetic unsaved edits preserved before restore.');
  await page.locator('#restore-draft-revision').dispatchEvent('click');
  await page.keyboard.type('Text attempted during restore');
  await page.waitForTimeout(50);
  check('pending restore rejects duplicate activation and cannot accept typing that reload would lose', restoreRequests === 1 && await page.locator('#f-body').inputValue() === 'Synthetic unsaved edits preserved before restore.');
  releaseRestore();
  await page.waitForFunction(() => document.getElementById('draft-revision-status').textContent === 'Synthetic restore unavailable.');
  check('failed restore re-enables the editor and retry without losing saved edits', !(await page.locator('#f-body').isDisabled()) && !(await page.locator('#restore-draft-revision').isDisabled()) && !(await page.locator('.editor-studio').evaluate((el) => el.inert)) && legacyDraft().body === 'Synthetic unsaved edits preserved before restore.');
  await page.locator('#restore-draft-revision').click();
  await page.waitForURL('**?revision_restored=1#history');
  await page.unroute(restoreUrl, holdRestore);
  check('restoring a persisted revision returns to History with visible confirmation', await page.locator('#revision-restored').isVisible() && await page.locator('#studio-panel-history').isVisible() && legacyDraft().body === revisionBaseline);
  check('restore first saves unsaved edits into recoverable history without publishing', !!db.prepare('SELECT id FROM draft_revisions WHERE draft_id=? AND json_extract(payload,\'$.fields.body\')=?').get(legacyId, 'Synthetic unsaved edits preserved before restore.') && legacyDraft().status === 'in_review' && legacyDraft().slug === null);
  const history = await (await fetch(BASE + `/api/admin/drafts/${legacyId}/revisions`, { headers: { Cookie: `__Host-imc_session=${token}` } })).json();
  check('history API returns metadata only', history.ok && history.revisions.length >= 3 && history.revisions.every((r) => Object.keys(r).sort().join(',') === 'createdAt,editor,id'));
  const unauthHistory = await fetch(BASE + `/api/admin/drafts/${legacyId}/revisions`, { redirect: 'manual' });
  check('revision history requires editor authentication', [401, 302, 303].includes(unauthHistory.status));
  const restoreForm = (version, revisionId) => { const data = new FormData(); data.set('version', String(version)); data.set('revisionId', String(revisionId)); return data; };
  check('stale HTTP restore refuses to overwrite newer edits', (await post(`/api/admin/drafts/${legacyId}/revisions`, restoreForm(legacyDraft().updated_at - 1, revisionTarget))).status === 409 && legacyDraft().body === revisionBaseline);
  const otherRevisionDraft = await createLegacy();
  const otherRevisionVersion = db.prepare('SELECT updated_at FROM drafts WHERE id=?').get(otherRevisionDraft).updated_at;
  check('HTTP restore cannot apply another draft revision', (await post(`/api/admin/drafts/${otherRevisionDraft}/revisions`, restoreForm(otherRevisionVersion, revisionTarget))).status === 404);

  // A deleted upload's numeric ID can be reused. History must never attach to that replacement.
  legacyId = await createLegacy(); await saveLegacy('one'); await uploadLegacy();
  const removedPhoto = db.prepare('SELECT id,media_key FROM draft_photos WHERE draft_id=?').get(legacyId);
  const markerBaseline = 'Synthetic older photo.\n\n{{photo 1}}';
  await saveLegacy('one', markerBaseline); await saveLegacy('one', 'Synthetic newer text without a marker.');
  const photoRevision = db.prepare('SELECT id FROM draft_revisions WHERE draft_id=? AND json_extract(payload,\'$.fields.body\')=? ORDER BY id DESC LIMIT 1').get(legacyId, markerBaseline).id;
  const remove = new FormData(); remove.set('version', String(legacyDraft().updated_at)); remove.set('op', `delete:${removedPhoto.id}`);
  assert.equal((await post(`/api/admin/drafts/${legacyId}/photos`, remove)).status, 303);
  await uploadLegacy();
  const replacementPhoto = db.prepare('SELECT id,media_key FROM draft_photos WHERE draft_id=?').get(legacyId);
  check('browser missing-media fixture reuses the deleted photo ID with a fresh identity', replacementPhoto.id === removedPhoto.id && replacementPhoto.media_key !== removedPhoto.media_key);
  await page.goto(BASE + `/admin/drafts/${legacyId}#history`);
  await page.waitForFunction((id) => [...document.getElementById('draft-revision-choice').options].some((o) => o.value === String(id)), photoRevision);
  await page.locator('#draft-revision-choice').selectOption(String(photoRevision));
  await page.locator('#restore-draft-revision').click();
  await page.waitForURL('**?revision_restored=1&missing_media=1#history');
  check('missing-media warning stays visible outside the history disclosure', await page.locator('#revision-missing-media').isVisible() && await page.locator('#revision-missing-media').evaluate((el) => !el.closest('details')));
  check('restored missing marker cannot silently bind a replacement upload', legacyDraft().body === 'Synthetic older photo.\n\n{{photo missing}}' && db.prepare('SELECT media_key FROM draft_photos WHERE draft_id=?').get(legacyId).media_key === replacementPhoto.media_key);
  if (shots) await page.screenshot({ path: path.join(shots, 'story-revision-history.png'), fullPage: true });
  const brokenData = path.join(scratch, 'synthetic-broken-db'); fs.mkdirSync(brokenData); fs.writeFileSync(path.join(brokenData, 'imconnected.db'), 'synthetic invalid sqlite fixture');
  const unavailableServer = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: ROOT, env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT + 1), DATA_DIR: brokenData, SITE_URL: `http://localhost:${PORT + 1}`, AUTH_SECRET: 'synthetic-unavailable-' + 'x'.repeat(32), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', PUBLISH_TOKEN: '', AGENT_API_TOKEN: '' }, stdio: 'ignore' });
  try {
    let unavailableResponse;
    for (let attempt = 0; attempt < 80; attempt++) { try { unavailableResponse = await fetch(`http://localhost:${PORT + 1}/announcements/`); break; } catch { await sleep(100); } }
    check('unreadable database makes the board503/no-store with no frozen archive fallback', unavailableResponse?.status === 503 && unavailableResponse.headers.get('cache-control') === 'no-store' && !(await unavailableResponse.text()).includes('data-board-kind'));
  } finally { const stopped = new Promise((resolve) => unavailableServer.once('exit', resolve)); unavailableServer.kill('SIGTERM'); await Promise.race([stopped, sleep(2000)]); if (unavailableServer.exitCode === null) unavailableServer.kill('SIGKILL'); }
  // ---- Drag modules onto the canvas and reorder by dragging (issue #151). Synthetic modules only.
  {
    const para = (id, text) => ({ id, type: 'text', text });
    // `modules` is a list, or a function of the uploaded photo's id (an image module must name one of the draft's own photos).
    const dndPage = async (modules, { photo = true, markdown = false, viewport = { width: 1440, height: 1000 }, reduced = false, touch = false } = {}) => {
      const made = await post('/api/admin/drafts/new', new FormData());
      const dId = Number(/\/drafts\/(\d+)/.exec(made.headers.get('location'))[1]);
      const version = () => String(db.prepare('SELECT updated_at FROM drafts WHERE id=?').get(dId).updated_at);
      let photoId = null;
      if (photo) {
        const up = new FormData(); up.set('version', version()); up.set('op', 'upload'); up.set('photos', new Blob([png], { type: 'image/png' }), 'synthetic.png');
        await post(`/api/admin/drafts/${dId}/photos`, up);
        photoId = db.prepare('SELECT id FROM draft_photos WHERE draft_id=?').get(dId).id;
      }
      const list = typeof modules === 'function' ? modules(photoId) : modules;
      const form = new FormData();
      for (const [name, value] of Object.entries({ version: version(), title: 'Synthetic drag and drop story', author: 'Synthetic Editor', section: 'news', area: 'conference', date: new Date().toISOString().slice(0, 10), body: markdown ? 'Synthetic Markdown body that stays Markdown, long enough to count as a story body.' : storyBlocksToMarkdown(list), photoLayout: 'one', photoCredit: 'Synthetic Photographer', storyBlocks: JSON.stringify(markdown ? [] : list) })) form.set(name, String(value));
      const saved = await post(`/api/admin/drafts/${dId}/save`, form);
      if (saved.status !== 200) assert.fail('synthetic drag draft save refused: ' + await saved.text());
      const ctx = await browser.newContext({ viewport, ...(reduced ? { reducedMotion: 'reduce' } : {}), ...(touch ? { hasTouch: true } : {}) });
      await ctx.addCookies([{ name: '__Host-imc_session', value: token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
      const pg = await ctx.newPage();
      pg.on('pageerror', (error) => pageErrors.push(String(error)));
      pg.on('dialog', (dialog) => dialog.accept());
      await pg.goto(`${BASE}/admin/drafts/${dId}`);
      await pg.locator('#module-outline').waitFor({ state: 'attached' });
      return { pg, ctx, dId, photoId };
    };
    const order = (pg) => pg.locator('#story-blocks').inputValue().then((v) => JSON.parse(v));
    const ids = (list) => list.map((b) => b.id);
    const status = (pg) => pg.locator('#module-status').textContent();
    const card = (pg, id) => pg.locator(`#module-outline > li[data-module-id="${id}"]`);
    const libraryItem = async (pg, type) => { await pg.locator('[data-studio-tab=modules]').click(); await openGroupOf(pg, `[data-library-item="${type}"]`); const item = pg.locator(`[data-library-item="${type}"]`); await item.scrollIntoViewIfNeeded(); return item; };
    const showCanvas = (pg) => pg.evaluate(() => scrollTo(0, Math.max(0, document.querySelector('#module-outline').getBoundingClientRect().top + scrollY - 200)));
    const lift = async (pg, source) => {
      if (await source.evaluate((el) => el.hasAttribute('data-drag-handle'))) { await showCanvas(pg); await pg.waitForTimeout(50); }
      const b = await source.boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2;
      await pg.mouse.move(x, y); await pg.mouse.down(); await pg.mouse.move(x + 3, y + 3); await pg.mouse.move(x + 14, y + 10, { steps: 3 });
      await pg.locator('.sb-drag-ghost').waitFor();
      await showCanvas(pg); // a library item is dragged from the sidebar; bring the canvas under the pointer
      await pg.waitForTimeout(300); // the cards finish folding the "+" rows away (a 180ms FLIP) before positions are read
      return { x, y };
    };
    const over = async (pg, x, y) => { await pg.mouse.move(x, y, { steps: 8 }); await pg.waitForTimeout(220); };
    const spot = async (pg, id, where) => { const b = await card(pg, id).boundingBox(); return { x: b.x + b.width / 2, y: where === 'top' ? b.y + 1 : where === 'bottom' ? b.y + b.height - 1 : b.y + b.height / 2 }; };
    const release = async (pg) => { await pg.mouse.up(); await pg.waitForTimeout(120); };
    const base = [para('a', 'Alpha synthetic'), para('b', 'Bravo synthetic'), para('c', 'Charlie synthetic')];

    // library -> top, middle, end
    {
      const { pg, ctx } = await dndPage(base);
      const heading = await libraryItem(pg, 'heading');
      await lift(pg, heading);
      const topSpot = await spot(pg, 'a', 'top');
      await over(pg, topSpot.x, topSpot.y);
      check('dragging a library item shows a ghost, a lifted source and a navy insertion line', await pg.locator('.sb-drag-ghost').isVisible() && await heading.evaluate((el) => el.classList.contains('is-lifted')) && await pg.locator('.sb-drop-line[data-state=ok]').isVisible());
      const line = await pg.locator('.sb-drop-line').boundingBox();
      check('the insertion line is 3px, navy and rounded', Math.abs(line.height - 3) < 0.6 && await pg.locator('.sb-drop-line').evaluate((el) => { const s = getComputedStyle(el); return s.backgroundColor === 'rgb(0, 59, 92)' && parseFloat(s.borderTopLeftRadius) > 0; }));
      check('neighbouring cards slide apart to make room (a translate on the cards after the line)', await pg.evaluate(() => [...document.querySelectorAll('#module-outline > li[data-module-card]')].some((li) => li.style.transform.startsWith('translateY'))) && await card(pg, 'a').evaluate((el) => getComputedStyle(el).transitionDuration) === '0.18s');
      if (shots) await pg.screenshot({ path: path.join(shots, 'drag-library-to-top.png') });
      await release(pg);
      let list = await order(pg);
      check('dropping a library item at the top inserts it first, exactly like + Add (defaults, selected)', list.length === 4 && list[0].type === 'heading' && list[0].level === 2 && list[0].text === '' && ids(list).slice(1).join() === 'a,b,c');
      check('the dropped module is selected, its settings open and the drop is announced', await pg.locator('#module-title').textContent() === 'Heading settings' && await pg.locator('[data-studio-tab=module]').getAttribute('aria-selected') === 'true' && (await status(pg)) === 'Heading added at the top.');
      check('only one module was added (the click after a drag is swallowed) and Undo removes it', list.length === 4 && await pg.locator('#blocks-undo').click().then(async () => (await order(pg)).length === 3));
      const quote = await libraryItem(pg, 'quote');
      await lift(pg, quote);
      const between = await spot(pg, 'a', 'bottom');
      await over(pg, between.x, between.y);
      await release(pg);
      list = await order(pg);
      check('dropping between two modules inserts there and says what it follows', list.length === 4 && ids(list).filter((i) => ['a', 'b', 'c'].includes(i)).join() === 'a,b,c' && list[1].type === 'quote' && (await status(pg)) === 'Quote added after Paragraph.');
      const divider = await libraryItem(pg, 'divider');
      await lift(pg, divider);
      const end = await spot(pg, 'c', 'bottom');
      await over(pg, end.x, end.y + 30);
      await release(pg);
      list = await order(pg);
      check('dropping below the last module appends it', list.length === 5 && list[4].type === 'divider');
      await ctx.close();
    }
    // library -> a Section column (empty and filled), invalid targets
    {
      const section = { id: 's', type: 'section', content: [[para('s1', 'In column one')], []] };
      const { pg, ctx } = await dndPage([para('a', 'Alpha synthetic'), section, para('z', 'Zulu synthetic')]);
      check('an empty Section column shows a drop area', await pg.locator('li[data-drop-empty]').count() === 1);
      const heading = await libraryItem(pg, 'heading');
      await lift(pg, heading);
      const empty = await pg.locator('li[data-drop-empty]').boundingBox();
      await over(pg, empty.x + empty.width / 2, empty.y + empty.height / 2);
      await release(pg);
      let list = await order(pg);
      check('a library item can be dropped into an empty Section column', list[1].content[1].length === 1 && list[1].content[1][0].type === 'heading' && list.length === 3);
      const quote = await libraryItem(pg, 'quote');
      await lift(pg, quote);
      const child = await spot(pg, 's1', 'bottom');
      await over(pg, child.x + 20, child.y);
      await release(pg);
      list = await order(pg);
      check('a library item can be dropped after a module inside a column', list[1].content[0].map((b) => b.type).join() === 'text,quote' && (await status(pg)).startsWith('Quote added after Paragraph'));
      const nested = await libraryItem(pg, 'section');
      const before = JSON.stringify(await order(pg));
      await lift(pg, nested);
      const col = await spot(pg, 's1', 'top');
      await over(pg, col.x + 20, col.y);
      check('a section over a Section column shows the not-allowed state with the reason', await pg.locator('.sb-drop-line[data-state=invalid]').isVisible() && (await pg.locator('.sb-drop-tip').textContent()).includes('Sections cannot be nested'));
      if (shots) await pg.screenshot({ path: path.join(shots, 'drag-invalid-target.png') });
      await release(pg);
      check('dropping a nested section changes nothing and says why', JSON.stringify(await order(pg)) === before && (await status(pg)).includes('Sections cannot be nested'));
      const again = await libraryItem(pg, 'section');
      await lift(pg, again);
      const topSpot = await spot(pg, 'z', 'top');
      await over(pg, topSpot.x, topSpot.y);
      await release(pg);
      list = await order(pg);
      check('a section can be dropped between top-level modules (three module spaces)', list.length === 4 && list[2].type === 'section' && list[2].content.length === 2);
      await ctx.close();
    }
    // image placement refused inside a section; a moved module can leave a section
    {
      const { pg, ctx } = await dndPage((photoId) => [{ id: 'img', type: 'image', photoId, alt: 'Synthetic wide photo', placement: 'wide' }, { id: 's', type: 'section', content: [[para('s1', 'Inside')], [para('s2', 'Inside two')]] }, para('tail', 'Tail synthetic')]);
      const imgBefore = JSON.stringify(await order(pg));
      check('the saved image module (with a placement) is on the canvas', JSON.parse(imgBefore)[0].placement === 'wide');
      await lift(pg, pg.locator('[data-drag-handle="img"]'));
      const col = await spot(pg, 's1', 'bottom');
      await over(pg, col.x + 20, col.y);
      check('an image with a size/alignment shows not-allowed over a Section column', await pg.locator('.sb-drop-line[data-state=invalid]').isVisible() && (await pg.locator('.sb-drop-tip').textContent()).includes('not available for photos inside a section'));
      await release(pg);
      check('refusing an image placement inside a section changes nothing', JSON.stringify(await order(pg)) === imgBefore && (await status(pg)).includes('Size and alignment is not available'));
      await lift(pg, pg.locator('[data-drag-handle="s1"]'));
      const top = await spot(pg, 'tail', 'bottom');
      await over(pg, top.x - 10, top.y + 24);
      await release(pg);
      const list = await order(pg);
      check('a module dragged out of a section column lands at the top level', list.map((b) => b.id).join() === 'img,s,tail,s1' && list[1].content[0].length === 0 && (await status(pg)).startsWith('Paragraph moved to position'));
      await ctx.close();
    }
    // over the limit
    {
      const sixty = Array.from({ length: 60 }, (_, i) => ({ id: `d${i}`, type: 'divider' }));
      const { pg, ctx } = await dndPage(sixty);
      const paragraph = await libraryItem(pg, 'text');
      await lift(pg, paragraph);
      const t = await spot(pg, 'd0', 'top');
      await over(pg, t.x, Math.max(t.y, 120));
      check('over the 60-module limit the line shows not-allowed', await pg.locator('.sb-drop-line[data-state=invalid]').isVisible());
      await release(pg);
      check('a drop over the limit adds nothing and gives the existing message', (await order(pg)).length === 60 && (await status(pg)).includes('A story can have up to 60 modules'));
      await ctx.close();
    }
    // reorder by dragging the handle
    {
      const { pg, ctx } = await dndPage(base);
      check('every module card has a labelled drag handle button', await pg.locator('#module-outline button[data-drag-handle]').count() === 3 && await pg.locator('button[data-drag-handle="a"]').getAttribute('aria-label') === 'Drag module 1 to reorder');
      await lift(pg, pg.locator('[data-drag-handle="c"]'));
      const t = await spot(pg, 'a', 'top');
      await over(pg, t.x, t.y);
      if (shots) await pg.screenshot({ path: path.join(shots, 'drag-reorder-line.png') });
      await release(pg);
      check('dragging the last module to the top reorders the stored storyBlocks', ids(await order(pg)).join() === 'c,a,b' && (await status(pg)) === 'Paragraph moved to position 1.');
      check('the moved card is highlighted briefly', await card(pg, 'c').evaluate((el) => el.classList.contains('sb-flash')));
      await pg.waitForTimeout(800);
      check('the highlight ends after about 600ms', await card(pg, 'c').evaluate((el) => !el.classList.contains('sb-flash')));
      await lift(pg, pg.locator('[data-drag-handle="c"]'));
      const e = await spot(pg, 'b', 'bottom');
      await over(pg, e.x, e.y + 20);
      await release(pg);
      check('dragging to the end reorders again and Undo restores the previous order', ids(await order(pg)).join() === 'a,b,c' && await pg.locator('#blocks-undo').click().then(async () => ids(await order(pg)).join() === 'c,a,b'));
      await lift(pg, pg.locator('[data-drag-handle="a"]'));
      const same = await spot(pg, 'a', 'top');
      await over(pg, same.x, same.y);
      check('dropping a module where it already is shows no line', await pg.locator('.sb-drop-line').isHidden());
      await release(pg);
      check('and changes nothing', ids(await order(pg)).join() === 'c,a,b');
      await pg.locator('[data-drag-handle="a"]').focus();
      await pg.keyboard.press('ArrowDown');
      check('the arrow keys on a handle move the module (keyboard path), announced', ids(await order(pg)).join() === 'c,b,a' && (await status(pg)).includes('moved to position 3'));
      await ctx.close();
    }
    // Escape cancels
    {
      const { pg, ctx } = await dndPage(base);
      const before = JSON.stringify(await order(pg));
      await lift(pg, pg.locator('[data-drag-handle="c"]'));
      const t = await spot(pg, 'a', 'top');
      await over(pg, t.x, t.y);
      await pg.keyboard.press('Escape');
      await pg.waitForTimeout(350);
      check('Escape cancels the drag: ghost, line and lift are gone, nothing changed, announced', JSON.stringify(await order(pg)) === before && await pg.locator('.sb-drag-ghost, .sb-drop-line').count() === 0 && await pg.locator('.is-lifted').count() === 0 && (await status(pg)) === 'Move cancelled.');
      await release(pg);
      check('releasing the pointer after Escape does nothing', JSON.stringify(await order(pg)) === before);
      const heading = await libraryItem(pg, 'heading');
      await lift(pg, heading); await pg.keyboard.press('Escape'); await pg.waitForTimeout(300); await release(pg);
      check('Escape also cancels a library drag without adding anything', JSON.stringify(await order(pg)) === before);
      await ctx.close();
    }
    // touch: a held press starts the drag; an early swipe is a scroll
    {
      const { pg, ctx } = await dndPage(base);
      const fire = (selector, type, x, y) => pg.evaluate(([sel, t, cx, cy]) => { document.querySelector(sel).dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: cx, clientY: cy, button: 0, buttons: t === 'pointerup' ? 0 : 1 })); }, [selector, type, x, y]);
      await showCanvas(pg); await pg.waitForTimeout(50);
      const hb = await pg.locator('[data-drag-handle="c"]').boundingBox();
      const hx = hb.x + hb.width / 2, hy = hb.y + hb.height / 2;
      await fire('[data-drag-handle="c"]', 'pointerdown', hx, hy);
      await pg.waitForTimeout(100);
      await fire('[data-drag-handle="c"]', 'pointermove', hx, hy - 30);
      await pg.waitForTimeout(300);
      check('a touch that moves before the long-press is a scroll: no drag starts', await pg.locator('.sb-drag-ghost').count() === 0);
      await fire('[data-drag-handle="c"]', 'pointerup', hx, hy - 30);
      await fire('[data-drag-handle="c"]', 'pointerdown', hx, hy);
      await pg.waitForTimeout(100);
      check('a touch needs a press of about 250ms before the drag starts', await pg.locator('.sb-drag-ghost').count() === 0);
      await pg.waitForTimeout(300);
      check('after the long-press the drag starts (lift and ghost)', await pg.locator('.sb-drag-ghost').count() === 1 && await pg.locator('.is-lifted').count() >= 1);
      const t = await spot(pg, 'a', 'top');
      await fire('[data-drag-handle="c"]', 'pointermove', t.x, t.y + 30);
      await fire('[data-drag-handle="c"]', 'pointermove', t.x, t.y);
      await pg.waitForTimeout(150);
      await fire('[data-drag-handle="c"]', 'pointerup', t.x, t.y);
      await pg.waitForTimeout(150);
      check('a touch-style drag through pointer events reorders the modules', ids(await order(pg)).join() === 'c,a,b');
      await ctx.close();
    }
    // auto-scroll near the window edges
    {
      const many = Array.from({ length: 40 }, (_, i) => para(`m${i}`, `Synthetic paragraph ${i}`));
      const { pg, ctx } = await dndPage(many, { viewport: { width: 1280, height: 800 } });
      await lift(pg, pg.locator('[data-drag-handle="m0"]'));
      const before = await pg.evaluate(() => scrollY);
      const b = await card(pg, 'm0').boundingBox();
      await pg.mouse.move(b.x + 100, 790, { steps: 6 });
      await pg.waitForTimeout(500);
      const down = await pg.evaluate(() => scrollY);
      check('dragging within 64px of the bottom edge scrolls the page', down > before + 40);
      await pg.mouse.move(b.x + 100, 20, { steps: 6 });
      await pg.waitForTimeout(500);
      check('dragging within 64px of the top edge scrolls back up', await pg.evaluate(() => scrollY) < down);
      await pg.mouse.move(b.x + 100, 400, { steps: 3 });
      await pg.waitForTimeout(100);
      const rest = await pg.evaluate(() => scrollY); await pg.waitForTimeout(300);
      check('scrolling stops away from the edges', await pg.evaluate(() => scrollY) === rest);
      await pg.keyboard.press('Escape'); await release(pg);
      await ctx.close();
    }
    // reduced motion: no transforms, transitions, ghost transform or flash
    {
      const { pg, ctx } = await dndPage(base, { reduced: true });
      check('the reduced-motion preference is on', await pg.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches));
      await lift(pg, pg.locator('[data-drag-handle="c"]'));
      const t = await spot(pg, 'a', 'top');
      await over(pg, t.x, t.y);
      const during = await pg.evaluate(() => ({
        shifted: [...document.querySelectorAll('#module-outline > li')].some((li) => li.style.transform !== ''),
        transitions: [...document.querySelectorAll('#module-outline > li')].some((li) => getComputedStyle(li).transitionDuration !== '0s'),
        ghost: document.querySelector('.sb-drag-ghost').style.transform,
        lineTransition: getComputedStyle(document.querySelector('.sb-drop-line')).transitionDuration,
        lift: [...document.querySelectorAll('.is-lifted, li:has(> .is-lifted)')].some((el) => getComputedStyle(el).scale !== 'none'),
      }));
      check('reduced motion: no card transforms, transitions, ghost transform, line animation or lift scale during a drag', !during.shifted && !during.transitions && during.ghost === '' && during.lineTransition === '0s' && !during.lift, JSON.stringify(during));
      check('reduced motion: the insertion line still shows where the module will land', await pg.locator('.sb-drop-line[data-state=ok]').isVisible());
      await release(pg);
      check('reduced motion: the drop works, with no flash and no running animations', ids(await order(pg)).join() === 'c,a,b' && await pg.locator('.sb-flash').count() === 0 && await pg.evaluate(() => document.getAnimations().length) === 0);
      await ctx.close();
    }
    // keyboard: Enter on a library item adds after the selected module; Markdown stories have no drop zone
    {
      const { pg, ctx } = await dndPage(base);
      await pg.locator('#module-outline [data-select-module="b"]').click();
      const heading = await libraryItem(pg, 'heading');
      await heading.focus(); await pg.keyboard.press('Enter');
      const list = await order(pg);
      check('Enter on a library item adds it after the selected module and announces it', ids(list).filter((i) => ['a', 'b', 'c'].includes(i)).join() === 'a,b,c' && list[2].type === 'heading' && (await status(pg)) === 'Heading module added.');
      await ctx.close();
    }
    {
      const { pg, ctx } = await dndPage([], { markdown: true });
      check('a Markdown story shows Split into modules, no drag handles and no drop zone', await pg.locator('#use-modules').isVisible() && await pg.locator('[data-drag-handle]').count() === 0 && await pg.locator('#module-canvas').isHidden() && await pg.locator('[data-library-item]:visible').count() === 0);
      await ctx.close();
    }
    // cancelling by blur must not leave a click swallower behind; a real touch (CDP) drag from a library item inserts instead of scrolling
    {
      const { pg, ctx } = await dndPage(base);
      const before = JSON.stringify(await order(pg));
      await lift(pg, pg.locator('[data-drag-handle="c"]'));
      await pg.evaluate(() => window.dispatchEvent(new Event('blur')));
      await pg.waitForTimeout(300);
      check('blur cancels a drag without changing anything', JSON.stringify(await order(pg)) === before && await pg.locator('.sb-drag-ghost, .sb-drop-line').count() === 0 && (await status(pg)) === 'Move cancelled.');
      await pg.mouse.up();
      await pg.getByRole('button', { name: 'Move down, module 1', exact: true }).click();
      check('after a blur cancel the next normal click works (no click swallower is left behind)', ids(await order(pg)).join() === 'b,a,c');
      await lift(pg, pg.locator('[data-drag-handle="c"]'));
      await pg.keyboard.press('Escape');
      await pg.mouse.up();
      await pg.waitForTimeout(150);
      await pg.getByRole('button', { name: 'Move down, module 1', exact: true }).click();
      check('after Escape the swallower ends with the release, so the next click works', ids(await order(pg)).join() === 'a,b,c');
      await lift(pg, pg.locator('[data-drag-handle="c"]'));
      await pg.keyboard.press('Escape');
      await pg.getByRole('button', { name: 'Move down, module 1', exact: true }).click(); // a press while the first is still held (no release seen)
      await pg.waitForTimeout(100);
      check('a new pointer press after Escape clears the swallower too', ids(await order(pg)).join() === 'b,a,c');
      await pg.mouse.up();
      await pg.waitForTimeout(100);
      await ctx.close();
    }
    {
      const { pg, ctx } = await dndPage(base, { touch: true, viewport: { width: 1280, height: 800 } });
      const cdp = await ctx.newCDPSession(pg);
      const item = await libraryItem(pg, 'heading');
      const b = await item.boundingBox();
      const point = (x, y) => [{ x, y, id: 1 }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(b.x + b.width / 2, b.y + b.height / 2) });
      await pg.waitForTimeout(350);
      check('a real touch held on a library item starts the drag (ghost and lift)', await pg.locator('.sb-drag-ghost').count() === 1 && await item.evaluate((el) => el.classList.contains('is-lifted')));
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(b.x + b.width / 2, b.y + b.height / 2 - 12) });
      await showCanvas(pg);
      await pg.waitForTimeout(300);
      const scrolled = await pg.evaluate(() => scrollY);
      const t = await spot(pg, 'b', 'top');
      for (const f of [0.25, 0.5, 0.75, 1]) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(b.x + (t.x - b.x) * f, b.y + (t.y - b.y) * f) }); await pg.waitForTimeout(40); }
      await pg.waitForTimeout(250);
      check('the page does not scroll under a touch drag that moves over the canvas', Math.abs(await pg.evaluate(() => scrollY) - scrolled) < 4);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await pg.waitForTimeout(250);
      const list = await order(pg);
      check('a real touch drag from a library item inserts the module where it was dropped', list.length === 4 && list[1].type === 'heading' && ids(list).filter((i) => ['a', 'b', 'c'].includes(i)).join() === 'a,b,c');
      await ctx.close();
    }
    {
      const { pg, ctx } = await dndPage(base, { touch: true, viewport: { width: 1280, height: 800 } });
      const cdp = await ctx.newCDPSession(pg);
      await showCanvas(pg); await pg.waitForTimeout(80);
      const grip = await pg.locator('[data-drag-handle="c"] > span').boundingBox();
      const point = (x, y) => [{ x, y, id: 1 }];
      const gx = grip.x + grip.width / 2, gy = grip.y + grip.height / 2;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(gx, gy) });
      await pg.waitForTimeout(350);
      check('a real touch held on a handle\'s grip starts the drag and it survives the capture handover', await pg.locator('.sb-drag-ghost').count() === 1);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(gx, gy - 10) });
      await pg.waitForTimeout(200);
      check('the drag is still on after the first move (the grip\'s lost capture did not cancel it)', await pg.locator('.sb-drag-ghost').count() === 1);
      await pg.waitForTimeout(250);
      const t = await spot(pg, 'a', 'top');
      for (const f of [0.3, 0.6, 1]) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(gx + (t.x - gx) * f, gy + (t.y - gy) * f) }); await pg.waitForTimeout(40); }
      await pg.waitForTimeout(250);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await pg.waitForTimeout(250);
      check('a touch drag from a handle\'s grip moves the card (stored order checked)', ids(await order(pg)).join() === 'c,a,b');
      check('the grip does not take pointer events itself', await pg.locator('[data-drag-handle="c"] > span').evaluate((el) => getComputedStyle(el).pointerEvents === 'none'));
      await ctx.close();
    }
    {
      const { pg, ctx } = await dndPage(base);
      await lift(pg, pg.locator('[data-drag-handle="c"]'));
      const t = await spot(pg, 'a', 'top');
      await over(pg, t.x, t.y);
      await release(pg);
      check('after a handle drag the moved module\'s handle has focus (keyboard users keep their place)', ids(await order(pg)).join() === 'c,a,b' && await pg.locator('[data-drag-handle="c"]').evaluate((el) => el === document.activeElement));
      check('drag handles are at least 44px wide', (await pg.locator('[data-drag-handle="c"]').boundingBox()).width >= 44);
      await ctx.close();
    }
    // a series for the pull request: lift, line, drop, settle
    if (shots) {
      const { pg, ctx } = await dndPage(base, { viewport: { width: 1280, height: 800 } });
      const item = await libraryItem(pg, 'quote');
      await pg.screenshot({ path: path.join(shots, 'drag-1-before.png') });
      await lift(pg, item);
      await pg.waitForTimeout(250);
      await pg.screenshot({ path: path.join(shots, 'drag-2-lift.png') });
      const t = await spot(pg, 'b', 'top');
      await over(pg, t.x, t.y);
      await pg.screenshot({ path: path.join(shots, 'drag-3-insertion-line.png') });
      await pg.mouse.up();
      await pg.waitForTimeout(60);
      await pg.screenshot({ path: path.join(shots, 'drag-4-drop-settle.png') });
      await pg.waitForTimeout(220);
      await pg.screenshot({ path: path.join(shots, 'drag-5-highlight.png') });
      await pg.waitForTimeout(700);
      await pg.screenshot({ path: path.join(shots, 'drag-6-done.png') });
      await ctx.close();
    }
  }
  check('editor browser interactions have no uncaught errors', pageErrors.length === 0);
  console.log(`\n${checks} story-builder browser checks passed.`);
} catch (error) {
  console.error(error);
  console.error(serverLog.join('').slice(-12000));
  process.exitCode = 1;
} finally {
  await browser?.close();
  db?.close();
  if (server.exitCode === null) {
    const done = new Promise((resolve) => server.once('exit', resolve));
    server.kill('SIGTERM');
    await Promise.race([done, sleep(3000)]);
    if (server.exitCode === null) server.kill('SIGKILL');
  }
  fs.rmSync(scratch, { recursive: true, force: true });
}
