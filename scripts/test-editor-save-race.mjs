#!/usr/bin/env node
// Actual editor client, synthetic page and intercepted local requests only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-editor-save-race-'));
// Playwright is not a dependency of this repo. PLAYWRIGHT_ROOT (a folder whose node_modules has it) overrides the normal resolution.
const playwrightRequire = process.env.PLAYWRIGHT_ROOT ? createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'package.json')) : createRequire(import.meta.url);
const { chromium } = (() => {
  for (const spec of ['playwright', '/opt/node22/lib/node_modules/playwright']) { try { return playwrightRequire(spec); } catch { /* try the next */ } }
  throw new Error('Playwright was not found. Install it or set PLAYWRIGHT_ROOT to a folder whose node_modules has it.');
})();
// CHROMIUM_PATH picks a browser; CHROMIUM_NO_SANDBOX=1 adds --no-sandbox (needed only when running as root, e.g. in a container).
const launchOptions = () => ({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
let browser;
try {
  const bundle = path.join(scratch, 'editor.js');
  await build({ input: path.join(root, 'src/scripts/draft-editor.ts'), output: { file: bundle, format: 'iife' }, platform: 'browser' });
  browser = await chromium.launch(launchOptions());
  const page = await browser.newPage();
  const saves = [];
  let published = 0;
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  await page.route('http://editor.test/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/save') {
      saves.push(route.request().postData());
      if (saves.length === 1) await pending;
      await route.fulfill({ json: { ok: true, updatedAt: saves.length + 1, savedBy: 'Synthetic Editor' } });
    } else if (pathname === '/preview') await route.fulfill({ contentType: 'text/html', body: '<div id="article-body"><p>Private preview</p></div>' });
    else if (pathname === '/publish') {
      published++;
      assert.equal(saves.length, 2, 'Publish must wait for a second save of the newer edits');
      await route.fulfill({ status: 204 });
    } else await route.fulfill({ contentType: 'text/html', body: `
      <form id="draft-form" data-save="/save" data-preview="/preview"><fieldset>
        <textarea id="f-body" name="body">Initial story</textarea>
        <select id="f-section"><option value="news">News</option></select>
        <select id="f-area"><option value="" data-section="news">None</option></select>
        <div id="f-column-wrap"></div><input name="version" value="1">
        <button id="save-btn" type="submit">Save</button></fieldset></form>
      <div id="save-status"></div><div id="conflict" hidden></div><iframe id="preview"></iframe><div id="split"></div>
      <form id="publish-form" action="/publish" method="post"><input name="version" value="1"><button id="publish" type="submit">Publish</button></form>` });
  });
  await page.goto('http://editor.test/');
  await page.addScriptTag({ content: fs.readFileSync(bundle, 'utf8') });
  await page.fill('#f-body', 'First saved text');
  await page.click('#save-btn');
  for (let i = 0; i < 50 && !saves.length; i++) await page.waitForTimeout(20);
  assert.equal(saves.length, 1);
  await page.fill('#f-body', 'Newer text typed while saving');
  await page.click('#publish');
  assert.equal(published, 0, 'Publish must wait while the first save is pending');
  release();
  for (let i = 0; i < 100 && !published; i++) await page.waitForTimeout(20);
  assert.equal(published, 1);
  assert.equal(saves.length, 2);
  assert.ok(saves[0].includes('First saved text'));
  assert.ok(saves[1].includes('Newer text typed while saving'));
  console.log('PASS pending-save publishing flushes the latest edits before submitting');

  // Issue #352: words typed during the last check, after the save, must not be left behind by Publish or Schedule.
  for (const [action, late] of [['publish', 'words'], ['schedule', 'words'], ['publish', 'month']]) {
    const again = await browser.newPage();
    const sent = [];
    let months = 0, posted = 0, hold = false, asked, free;
    await again.route('http://editor.test/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/save') {
        sent.push(route.request().postData());
        await route.fulfill({ json: { ok: true, updatedAt: sent.length + 1, savedBy: 'Synthetic Editor' } });
      } else if (pathname === '/magazine') {
        months++;
        await route.fulfill({ json: { ok: true, was: '2027-02' } });
      } else if (pathname === '/presence') {
        if (hold) { hold = false; asked(); await new Promise((resolve) => { free = resolve; }); }
        await route.fulfill({ json: { ok: true, others: [] } });
      } else if (pathname === '/preview') await route.fulfill({ json: { ok: true, doc: '<p>Private preview</p>' } });
      else if (pathname === `/${action}`) { posted++; await route.fulfill({ status: 204 }); }
      else await route.fulfill({ contentType: 'text/html', body: `
        <form id="draft-form" data-save="/save" data-preview="/preview"><fieldset>
          <textarea id="f-body" name="body">Initial story</textarea>
          <select id="f-section"><option value="news">News</option></select>
          <select id="f-area"><option value="" data-section="news">None</option></select>
          <input name="version" value="1"><button id="save-btn" type="submit">Save</button></fieldset></form>
        <div id="save-status"></div><div id="conflict" hidden></div><iframe id="preview"></iframe>
        <form id="magazine-form" action="/magazine" method="post"><input type="hidden" name="was" value=""><select id="month" name="month"><option value="">None</option><option value="2027-02">February</option></select></form>
        <div class="editor-studio"><div id="ed-dock" data-presence="/presence"><p id="presence-note" hidden></p><p id="presence-live"></p><div id="signed-out" hidden></div></div></div>
        <form id="${action}-form" action="/${action}" method="post"><input name="version" value="1"><button id="go" type="submit">Go</button></form>` });
    });
    await again.goto('http://editor.test/');
    await again.addScriptTag({ content: fs.readFileSync(bundle, 'utf8') });
    await again.fill('#f-body', 'Saved before the button');
    const checking = new Promise((resolve) => { asked = resolve; });
    hold = true;
    await again.click('#go');
    await checking;
    if (late === 'words') await again.fill('#f-body', 'Typed during the last check');
    else await again.selectOption('#month', '2027-02');
    free();
    await again.waitForFunction(() => document.getElementById('save-status').textContent.includes('press the button again'));
    assert.equal(posted, 0, `${action} must not be posted past a change made during the last check`);
    if (late === 'words') assert.ok(sent.at(-1).includes('Typed during the last check'), 'the late edit is saved');
    else assert.equal(months, 1, 'the month chosen during the check is saved');
    const gone = again.waitForRequest((r) => r.url() === `http://editor.test/${action}`);
    await again.click('#go');
    assert.ok((await gone).postData().includes(`version=${sent.length + 1}`), 'the second press sends the latest saved version');
    await again.close();
    console.log(`PASS ${action} stops for ${late === 'words' ? 'an edit made' : 'a magazine month chosen'} during the last check, saves it and goes on the next press`);
  }
} finally {
  await browser?.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
