#!/usr/bin/env node
// Typing on the story on Review (issue #346) against the BUILT server, in a browser: plain and formatted paragraphs and
// headings are typed on where they stand and saved as the Markdown they were, the rest is shown and left alone. Throwaway DATA_DIR, synthetic data only.
//   npm run build
//   node scripts/test-review-typing.mjs      # from the repo root; PORT (default 16346), PLAYWRIGHT_ROOT, CHROMIUM_PATH
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 16346);
const BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-review-typing-'));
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
const BODY = ['A made-up opening paragraph with **bold words** and [a link](https://example.invalid/x) in it.', '## A made-up heading', 'A second made-up paragraph, plain and simple.', '- a made-up item\n- another made-up item', 'The last made-up paragraph, with a 2 < 3 and an ampersand & such.'].join('\n\n');
const draft = (title, body) => add(`INSERT INTO drafts (status, source, title, dek, section, area, body, author, date, review_state, created_at, updated_at, story_blocks) VALUES ('new', 'form', ?, 'A made-up summary.', 'news', 'conference', ?, 'Synthetic Author', '2027-01-01', 'submitted', ?, ?, '[]')`, title, body, now, now);
const id = draft('Synthetic typed story', BODY);
const fenced = draft('Synthetic story with code', 'Made-up words.\n\n```\ncode\n\nmore code\n```');
const row = () => db.prepare('SELECT title, dek, body FROM drafts WHERE id = ?').get(id);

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
  for (const [width, height, touch] of [[1280, 900, false], [768, 1000, false], [390, 844, true]]) {
    db.prepare('UPDATE drafts SET title = ?, dek = ?, body = ? WHERE id = ?').run('Synthetic typed story', 'A made-up summary.', BODY, id);
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch });
    await context.addCookies([{ name: '__Host-imc_session', value: token, domain: 'localhost', path: '/', secure: true }]);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('dialog', (d) => d.accept());
    await page.goto(`${BASE}/admin/review?draft=${id}`);
    await page.waitForLoadState('networkidle');
    const lines = page.locator('.rv-text .rv-type');
    check(`${width}: paragraphs and the heading can be typed into`, await lines.count() === 4, await lines.count());
    check(`${width}: the list is shown and left alone`, await page.locator('.rv-text li').count() === 2 && await page.locator('.rv-text li[contenteditable]').count() === 0);
    check(`${width}: no sideways scroll`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `review-typing-${width}.png`) });
    const end = async (line) => { if (touch) await line.tap(); else await line.click(); await line.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r); }); };
    await end(lines.nth(0));
    await page.keyboard.type(' Typed *here*.');
    await page.keyboard.press('Enter');
    await end(lines.nth(1));
    await page.keyboard.type(' changed');
    await page.locator('.rv-headline').fill('Synthetic new headline');
    await page.locator('.rv-headline').press('Enter');
    check(`${width}: Enter in the headline adds no line`, await page.locator('.rv-headline').inputValue() === 'Synthetic new headline');
    await page.locator('[data-save]').click();
    await page.locator('#rv-status', { hasText: 'Saved.' }).waitFor();
    const saved = row();
    const want = BODY.replace('in it.', 'in it. Typed \\*here\\*.').replace('## A made-up heading', '## A made-up heading changed');
    check(`${width}: saved as the Markdown it was, with only the typed words added`, saved.body === want, JSON.stringify(saved.body));
    check(`${width}: the headline is saved`, saved.title === 'Synthetic new headline');
    // Typing goes on after a save, and words typed while the page redraws itself are kept.
    await page.route(`**/admin/review?draft=${id}`, async (route) => { await new Promise((r) => setTimeout(r, 1200)); await route.continue(); });
    await end(lines.nth(2));
    await page.keyboard.type(' Second round.');
    await page.locator('[data-save]').click();
    await page.locator('#rv-status', { hasText: 'Saved.' }).waitFor();
    await end(lines.nth(2));
    await page.keyboard.type(' Typed slowly while the page redraws itself.', { delay: 45 });
    await page.keyboard.press('Backspace');
    await page.keyboard.type('!  ');
    await page.unroute(`**/admin/review?draft=${id}`);
    await page.locator('[data-save]').click();
    await page.locator('#rv-status', { hasText: 'Saved.' }).waitFor();
    await page.waitForTimeout(300);
    check(`${width}: typing after a save and during its redraw is all kept`, row().body.includes('plain and simple. Second round. Typed slowly while the page redraws itself!'), JSON.stringify(row().body));
    check(`${width}: no unseen non-breaking spaces are stored`, !row().body.includes('\u00a0'));
    await end(lines.nth(1));
    await page.keyboard.type(' in C #');
    await page.locator('[data-save]').click();
    await page.locator('#rv-status', { hasText: 'Saved.' }).waitFor();
    check(`${width}: a # at the end of a heading is kept`, row().body.includes('## A made-up heading changed in C \\#'), JSON.stringify(row().body));
    // Typed into the text box: the lines stop until the next save, so older words can't come back over them.
    await page.locator('#rv-words summary').click();
    await page.locator('textarea[name="body"]').fill('Made-up words from the box.');
    check(`${width}: typing in the text box stops typing on the story`, await page.locator('.rv-text [contenteditable]').count() === 0);
    await context.close();
  }
  const context = await browser.newContext({ javaScriptEnabled: false });
  await context.addCookies([{ name: '__Host-imc_session', value: token, domain: 'localhost', path: '/', secure: true }]);
  const page = await context.newPage();
  await page.goto(`${BASE}/admin/review?draft=${id}`);
  check('without JavaScript the story is drawn and the text box is there', await page.locator('.rv-text h2').count() === 1 && await page.locator('textarea[name="body"]').count() === 1 && await page.locator('[contenteditable]').count() === 0);
  await page.goto(`${BASE}/admin/review?draft=${fenced}`);
  check('text that parts would change the meaning of is drawn whole', await page.locator('.rv-text [data-part]').count() === 0 && await page.locator('.rv-text pre').count() === 1);
  await context.close();
  { // Publish saves what was typed on the story first.
    db.prepare('UPDATE drafts SET title = ?, body = ? WHERE id = ?').run('Synthetic typed story', BODY, id);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addCookies([{ name: '__Host-imc_session', value: token, domain: 'localhost', path: '/', secure: true }]);
    const page = await context.newPage();
    await page.goto(`${BASE}/admin/review?draft=${id}`);
    await page.waitForLoadState('networkidle');
    await page.locator('.rv-text .rv-type').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Before publishing.');
    await page.locator('[data-confirm="publish"] summary').click();
    await page.getByRole('button', { name: 'Yes, publish now' }).click();
    await page.waitForURL(/[?&]n=published/);
    const story = db.prepare('SELECT body FROM stories').get();
    check('Publish saves the words typed on the story and publishes them', !!story && story.body.includes('Before publishing.'), JSON.stringify(story));
    await context.close();
  }

  check('no script errors', errors.length === 0, errors.join(' | '));
} finally {
  await browser?.close();
  server.kill();
  db.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
