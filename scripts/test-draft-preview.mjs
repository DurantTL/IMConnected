#!/usr/bin/env node
// The editor's preview (issue #347) against the BUILT server, in a browser: it is the story page with what was typed last,
// it runs nothing and follows no link, it is drawn only while open, and "Edit on the page" opens the new editor at the
// same place. Throwaway DATA_DIR, synthetic data only.
//   npm run build
//   node scripts/test-draft-preview.mjs      # from the repo root; PORT (default 16347), PLAYWRIGHT_ROOT, CHROMIUM_PATH
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 16347);
const BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-preview-'));
const dataDir = path.join(scratch, 'data');
let passes = 0, fails = 0, server;
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };

const db = openDatabase(dataDir);
runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
const add = (sql, ...a) => Number(db.prepare(sql).run(...a).lastInsertRowid);
add('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
const now = Date.now();
const user = add('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', 'preview@synthetic.invalid', 'Synthetic editor', 'admin', 'full', 'active', now, now, now);
const token = randomBytes(32).toString('base64url');
add('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', createHash('sha256').update(token).digest('hex'), user, now, now, now + 86400000, now);
const paragraphs = Array.from({ length: 30 }, (_, i) => `Made-up paragraph number ${i + 1}, with enough invented words in it to take a line or two of the page.`);
const draft = (title, { blocks = null, announcement = null } = {}) => add(`INSERT INTO drafts (status, source, title, dek, section, area, body, author, date, review_state, created_at, updated_at, story_blocks, announcement) VALUES ('new', 'editor', ?, 'A made-up summary.', 'news', 'conference', ?, 'Synthetic Author', '2027-01-01', 'draft', ?, ?, ?, ?)`,
  title, paragraphs.join('\n\n'), now, now, blocks ? JSON.stringify(blocks) : '[]', announcement ? JSON.stringify(announcement) : null);
const plain = draft('Synthetic plain story');
const modular = draft('Synthetic module story', { blocks: paragraphs.map((text, i) => ({ id: `p${i + 1}`, type: 'text', text })) });
const text = (id, t) => ({ id, type: 'text', text: t });
const lead = paragraphs.slice(0, 20).map((t, i) => text(`l${i}`, t));
const long = draft('Synthetic long module', { blocks: [text('one', paragraphs.join('\n\n'))] });
const columns = draft('Synthetic columns', { blocks: [...lead, { id: 's1', type: 'section', columns: 2, content: [[text('c1', 'Made-up column words at the left.')], [text('c2', 'Made-up column words at the right.')]] }, ...paragraphs.slice(0, 10).map((t, i) => text(`m${i}`, t))] });
const broken = draft('Synthetic line breaks', { blocks: null });
db.prepare('UPDATE drafts SET body = ? WHERE id = ?').run(Array.from({ length: 30 }, (_, i) => `Made-up broken line number ${i + 1}\nand the rest of it on a second line, with more invented words.`).join('\n\n'), broken);
const listed = draft('Synthetic list', { blocks: [...lead, text('before', 'Made-up words before the list.'), { id: 'li1', type: 'list', style: 'bullet', items: ['Made-up item 1', 'Made-up item 2', 'Made-up item 3'] }, ...paragraphs.slice(0, 10).map((t, i) => text(`n${i}`, t))] });
const flyer = draft('Synthetic announcement with a clip', { announcement: { kind: 'announcement' }, blocks: [{ id: 'c1', type: 'clip', file: `${'a'.repeat(64)}.mp4`, top: true, title: 'Made-up clip' }, { id: 't1', type: 'text', text: paragraphs[0] }] });
add('INSERT INTO draft_photos (draft_id, path, url, ext, alt, caption, position, media_key, created_at) VALUES (?, NULL, ?, NULL, ?, ?, 0, ?, 1)', flyer, 'https://synthetic.invalid/made-up-flyer.jpg', 'A made-up flyer', '', randomBytes(8).toString('hex'));

server = spawn(process.execPath, ['dist/server/entry.mjs'], {
  cwd: ROOT,
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-preview-' + 's'.repeat(40), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', PHOTO_TWINS_DELAY_MS: '3600000', NO_PROXY: 'localhost,127.0.0.1' },
  stdio: 'ignore',
});
const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/opt/node-tools', 'package.json'));
const { chromium } = require('playwright');
let browser;
try {
  for (let i = 0; i < 150; i++) { try { await fetch(`${BASE}/admin/login`); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const errors = [];
  const open = async (id, view = 'classic') => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addCookies([{ name: '__Host-imc_session', value: token, domain: 'localhost', path: '/', secure: true }]);
    await context.addInitScript(([u, v]) => { try { localStorage.setItem('imc.storyEditor.view.v1', JSON.stringify({ [u]: v })); } catch { /* the sandboxed frame */ } }, [String(user), view]);
    await context.route('https://**', (route) => route.abort());
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    const drawn = [];
    page.on('request', (r) => { if (r.url().endsWith(`/admin/drafts/${id}/preview`)) drawn.push(r); });
    await page.goto(`${BASE}/admin/drafts/${id}`);
    await page.waitForLoadState('networkidle');
    return { page, context, drawn };
  };
  const frame = (page) => page.frameLocator('#preview');
  const openPreview = async (page) => { await page.locator('[data-studio-preview]').first().click(); await frame(page).locator('#article-body').waitFor(); };
  /** Is the paragraph holding these words inside the window, in the new editor? */
  const seenOnPage = (page, words) => page.waitForFunction((w) => {
    const f = document.querySelector('iframe.cv-frame');
    const el = [...(f?.contentDocument?.querySelectorAll('#article-body p') ?? [])].find((p) => p.textContent.startsWith(w));
    if (!el) return false;
    const top = f.getBoundingClientRect().top + el.getBoundingClientRect().top;
    return top > 0 && top < innerHeight;
  }, words, { timeout: 8000 }).then(() => true, () => false);

  for (const [id, name] of [[plain, 'plain'], [modular, 'modules']]) {
    const { page, context, drawn } = await open(id);
    check(`${name}: nothing is drawn while the preview is closed`, drawn.length === 0, drawn.length);
    await page.locator('#f-title').fill('Synthetic headline typed just now');
    await page.waitForTimeout(1200);
    check(`${name}: ...nor after typing`, drawn.length === 0, drawn.length);
    await openPreview(page);
    check(`${name}: the preview shows what was typed`, (await frame(page).locator('h1').textContent())?.includes('typed just now'));
    check(`${name}: ...and is the story page, with its header and footer`, await frame(page).locator('footer').count() > 0);
    await frame(page).locator('header a').first().click({ force: true }).catch(() => {});
    await page.waitForTimeout(500);
    check(`${name}: a press on a link leaves the preview as it was`, await frame(page).locator('#article-body').count() === 1);
    await page.evaluate(() => { const f = document.getElementById('preview'); const p = [...f.contentDocument.querySelectorAll('#article-body p')].find((el) => el.textContent.startsWith('Made-up paragraph number 20,')); f.contentWindow.scrollTo(0, f.contentWindow.scrollY + p.getBoundingClientRect().top - 20); });
    await page.locator('[data-preview-edit]').press('Enter');
    check(`${name}: Edit on the page opens the new editor at the same place`, await seenOnPage(page, 'Made-up paragraph number 20,'));
    await page.waitForTimeout(1500);
    check(`${name}: ...and stays there`, await seenOnPage(page, 'Made-up paragraph number 20,'));
    check(`${name}: ...with what was typed kept`, await page.locator('#f-title').inputValue() === 'Synthetic headline typed just now');
    // Again from the new editor itself, at another place.
    await openPreview(page);
    await page.waitForTimeout(500);
    await page.evaluate(() => { const f = document.getElementById('preview'); const p = [...f.contentDocument.querySelectorAll('#article-body p')].find((el) => el.textContent.startsWith('Made-up paragraph number 8,')); f.contentWindow.scrollTo(0, f.contentWindow.scrollY + p.getBoundingClientRect().top - 20); });
    await page.locator('[data-preview-edit]').click();
    check(`${name}: ...also when the new editor is already showing`, await seenOnPage(page, 'Made-up paragraph number 8,'));
    await context.close();
  }

  // The usual shapes (a review found each of these losing the place): one long module, columns, soft line breaks, a list.
  for (const [id, shape, wanted] of [
    [long, 'one long text module', 'Made-up paragraph number 24,'],
    [columns, 'two columns low in the story', 'Made-up column words at the left'],
    [broken, 'plain text with line breaks', 'Made-up broken line number 22'],
    [listed, 'a list low in the story', 'Made-up item 3'],
  ]) {
    const { page, context } = await open(id);
    await openPreview(page);
    await page.waitForTimeout(500);
    await page.evaluate((w) => {
      const f = document.getElementById('preview');
      const el = [...f.contentDocument.querySelectorAll('#article-body :is(p, li)')].find((p) => p.textContent.trim().startsWith(w));
      f.contentWindow.scrollTo(0, f.contentWindow.scrollY + el.getBoundingClientRect().top - 45);
    }, wanted);
    await page.locator('[data-preview-edit]').click();
    const there = await page.waitForFunction((w) => {
      const f = document.querySelector('iframe.cv-frame');
      const el = [...(f?.contentDocument?.querySelectorAll('#article-body :is(p, li)') ?? [])].find((p) => p.textContent.trim().startsWith(w));
      if (!el) return false;
      const top = f.getBoundingClientRect().top + el.getBoundingClientRect().top;
      return top > 0 && top < innerHeight - 20;
    }, wanted, { timeout: 8000 }).then(() => true, () => false);
    await page.waitForTimeout(1200);
    check(`${shape}: the same line is in view in the new editor`, there && await seenOnPage(page, wanted.startsWith('Made-up item') ? 'Made-up words before the list' : wanted), wanted);
    await context.close();
  }

  { // Someone who starts on the page while it is still coming is not pulled away.
    const { page, context } = await open(long);
    await openPreview(page);
    await page.waitForTimeout(500);
    await page.evaluate(() => { const f = document.getElementById('preview'); f.contentWindow.scrollTo(0, 1e6); });
    await page.route(`**/admin/drafts/${long}/canvas`, async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
    await page.locator('[data-preview-edit]').click();
    const first = page.frameLocator('iframe.cv-frame').locator('#article-body p').first();
    await first.click();
    await page.keyboard.type('Typed early. ');
    const before = await page.evaluate(() => scrollY);
    await page.waitForTimeout(3000);
    check('typing before the drawing arrives keeps the page where it is', Math.abs(await page.evaluate(() => scrollY) - before) < 60, `${before} -> ${await page.evaluate(() => scrollY)}`);
    await context.close();
  }

  const { page, context } = await open(flyer);
  await openPreview(page);
  check('an announcement with a clip "instead of the main photo" still shows its flyer', await frame(page).locator('img[alt="A made-up flyer"]').count() > 0);
  await page.route(`**/admin/drafts/${flyer}/preview`, (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }));
  await page.locator('[data-preview-close]').click();
  await page.locator('[data-studio-preview]').first().click();
  await page.waitForFunction(() => document.getElementById('ed-preview-status')?.textContent.includes('could not be updated'), null, { timeout: 5000 }).catch(() => {});
  check('a failed drawing says so', (await page.locator('#ed-preview-status').textContent())?.includes('out of date'));
  check('...and is never shown as the story', await frame(page).locator('#article-body').count() === 1);
  await context.close();
  check('no script errors', errors.length === 0, errors.join(' | '));
} finally {
  await browser?.close();
  server.kill();
  db.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
