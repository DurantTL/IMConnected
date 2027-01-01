// Issue #351: the Website screen, home page first. Built server on a throwaway DATA_DIR, synthetic stories only.
// The browser part (press the picture, draw unsaved changes, phone width) needs Playwright and is left out without it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { defaultBlocks } from '../src/lib/homepage-layout.ts';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd(), PORT = process.env.PORT || '4891', BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-website-screen-'));
let db, server, browser, checks = 0; const logs = [];
const check = (name, ok) => { assert.ok(ok, name); checks++; console.log('PASS ' + name); };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  db = openDatabase(scratch); runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  const now = Date.now(), run = (sql, ...v) => db.prepare(sql).run(...v), row = (sql, ...v) => db.prepare(sql).get(...v);
  run('INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?)', 'git_adopted_at', String(now), now);
  const sessions = {};
  for (const role of ['admin', 'editor']) {
    const id = Number(run("INSERT INTO users(email,name,role,status,created_at,updated_at,access,new_dashboard) VALUES(?,?,?,'active',?,?,'full',1)", `${role}@synthetic.invalid`, `Synthetic ${role}`, role, now, now).lastInsertRowid), token = randomBytes(32).toString('base64url');
    run('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)', createHash('sha256').update(token).digest('hex'), id, now, now, now + 3600000);
    sessions[role] = { id, token };
  }
  const today = new Date(now).toISOString().slice(0, 10);
  for (let i = 1; i <= 3; i++) run("INSERT INTO stories (slug,title,dek,section,area,author,date,body,status,source,published_at,updated_at,draft) VALUES (?,?,'A made-up summary.','news','conference','Synthetic Author',?,'A made-up paragraph.','live','editor',?,?,0)", `synthetic-${i}`, `Synthetic story ${i}`, today, now, now);

  server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: ROOT, env: { ...process.env, HOST: '127.0.0.1', PORT, DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-website-auth-' + 's'.repeat(40), AGENT_API_TOKEN: '', PUBLISH_TOKEN: '', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(String(d))); server.stderr.on('data', (d) => logs.push(String(d)));
  let ready = false; for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/admin/login'); ready = true; break; } catch { await delay(100); } }
  check('the built server starts', ready);

  const headers = (role = 'admin') => ({ Origin: BASE, Cookie: `__Host-imc_session=${sessions[role].token}` });
  const get = async (url, role = 'admin') => { const res = await fetch(BASE + url, { redirect: 'manual', headers: role ? headers(role) : {} }); return { status: res.status, text: await res.text() }; };
  const saved = () => { const r = row('SELECT version,blocks FROM homepage_layout WHERE id=1'); return r ? { version: r.version, blocks: JSON.parse(r.blocks) } : { version: 0, blocks: defaultBlocks() }; };
  const form = (blocks, version, action, more = {}) => {
    const f = new URLSearchParams({ version: String(version), action, page_user: String(sessions.admin.id), ...more });
    blocks.forEach((b, i) => { f.set(`key.${i}`, b.key); if (b.visible) f.set(`visible.${i}`, 'on'); if (b.section !== undefined) f.set(`section.${i}`, b.section); });
    return f;
  };
  const post = async (url, body, role = 'admin') => { const res = await fetch(BASE + url, { method: 'POST', redirect: 'manual', headers: { ...headers(role), 'Content-Type': 'application/x-www-form-urlencoded' }, body }); return { status: res.status, text: await res.text() }; };
  const hidden = (blocks, key) => blocks.map((b) => (b.key === key ? { ...b, visible: false } : b));

  // Who may open it.
  check('a signed-out visitor is sent to sign in', (await get('/admin/website', null)).status === 302);
  check('someone without the home page permission is refused, and may not save', (await get('/admin/website', 'editor')).status === 403 && (await post('/admin/website', form(hidden(saved().blocks, 'cta'), 0, 'save'), 'editor')).status === 403 && !row('SELECT 1 FROM homepage_layout'));
  const page = await get('/admin/website');
  check('the screen lists every block once with its choices', page.status === 200 && defaultBlocks().every((b) => page.text.split(`name="key.`).length - 1 === defaultBlocks().length && page.text.includes(`data-panel="${b.key}"`)));
  check('the new menu has Website, and the current dashboard’s menu does not', page.text.includes('href="/admin/website"'));
  run('UPDATE users SET new_dashboard=0 WHERE id=?', sessions.admin.id);
  check('...for someone who has not switched', !(await get('/admin')).text.includes('/admin/website'));
  run('UPDATE users SET new_dashboard=1 WHERE id=?', sessions.admin.id);

  // Staging and saving are the layout form's own.
  let r = await post('/admin/website', form(saved().blocks, 0, 'down:0'));
  check('Move down stages on the screen and saves nothing', r.status === 200 && r.text.includes('Unsaved changes') && r.text.includes('action="/admin/website"') && !row('SELECT 1 FROM homepage_layout'));
  r = await post('/admin/website', form(saved().blocks, 0, 'add-part:quote'));
  check('Add a part selects the new part and names this screen’s button', r.status === 200 && /data-panel="part-[^"]+" data-current/.test(r.text) && r.text.includes('then Save to website'));
  r = await post('/admin/website', form(hidden(saved().blocks, 'cta'), 0, 'save'));
  check('Save to website saves the layout and audits it', r.status === 200 && saved().version === 1 && saved().blocks.find((b) => b.key === 'cta').visible === false && !!row("SELECT 1 FROM audit_log WHERE action='homepage.update'"));
  r = await post('/admin/website', form(saved().blocks, 0, 'save'));
  check('an old version is refused and changes nothing', r.status === 409 && saved().version === 1);

  // The picture.
  const marked = await post('/admin/homepage/preview', form(saved().blocks, 1, 'stage', { marks: '1' }));
  check('the picture marks each block and has no preview bar', marked.status === 200 && marked.text.includes('data-ws-preview') && marked.text.includes('<!--b:hero-->') && !marked.text.includes('class="preview-bar"'));
  const plain = await post('/admin/homepage/preview', form(saved().blocks, 1, 'stage'));
  check('the ordinary preview is as it was', plain.text.includes('class="preview-bar"') && !plain.text.includes('<!--b:') && !plain.text.includes('data-ws-preview'));
  check('the public page has no marks', !(await get('/', null)).text.includes('<!--b:'));

  // The Menu and Colors tabs: the same stores as their Settings screens.
  const nav = () => row('SELECT version,items FROM site_navigation WHERE id=1');
  const menu = (version, links, more = {}) => {
    const f = new URLSearchParams({ version: String(version), action: 'save', page_user: String(sessions.admin.id), ...more });
    links.forEach(([label, href], i) => { f.set(`id.${i}`, `synthetic-${i}`); f.set(`label.${i}`, label); f.set(`href.${i}`, href); f.set(`order.${i}`, String(i + 1)); f.set(`visible.${i}`, 'on'); });
    return f;
  };
  for (const url of ['/admin/website/menu', '/admin/website/colors']) check(`${url} is refused without its permission and needs sign-in`, (await get(url, 'editor')).status === 403 && (await get(url, null)).status === 302);
  check('the tabs are on the Home page tab', page.text.includes('href="/admin/website/menu"') && page.text.includes('href="/admin/website/colors"'));
  let m = await post('/admin/website/menu-preview', menu(0, [['Synthetic link', '/news/'], ['Half typed', '']]));
  check('the menu picture draws the unsaved menu, leaves out a half typed link and saves nothing', m.status === 200 && m.text.includes('Synthetic link') && !m.text.includes('Half typed') && m.text.includes('data-ws-preview') && !nav() && !(await get('/', null)).text.includes('Synthetic link'));
  m = await post('/admin/website/menu', menu(0, [['Synthetic link', '/news/'], ['Half typed', '']]));
  check('a menu that cannot be saved keeps what was typed', m.status === 400 && m.text.includes('value="Half typed"') && !nav());
  m = await post('/admin/website/menu', menu(0, [['Synthetic link', '/news/']], { page_user: '999' }));
  check('a page opened by someone else is refused', m.status === 409 && !nav());
  m = await post('/admin/website/menu', menu(0, [['Synthetic link', '/news/']]));
  check('Save to website saves the menu and audits it', m.status === 200 && nav().version === 1 && (await get('/', null)).text.includes('Synthetic link') && !!row("SELECT 1 FROM audit_log WHERE action='site.navigation'"));
  m = await post('/admin/website/menu', menu(0, [['Older typing', '/news/']]));
  check('an old menu version is refused, keeps the typing and changes nothing', m.status === 409 && m.text.includes('value="Older typing"') && nav().version === 1);
  const moved = menu(1, [['First', '/news/'], ['Second', 'not a link']]);
  moved.set('order.0', '2'); moved.set('order.1', '1');
  m = await post('/admin/website/menu', moved);
  check('a refused save keeps the moved order', m.status === 400 && m.text.indexOf('value="Second"') < m.text.indexOf('value="First"') && nav().version === 1);
  m = await post('/admin/website/menu', menu(1, [['Entered', '/news/']], { action: 'stage' }));
  check('Enter in a field saves nothing and keeps the typing', m.status === 200 && nav().version === 1 && m.text.includes('value="Entered"') && m.text.includes('Unsaved changes'));
  const colors = (version, theme) => new URLSearchParams({ version: String(version), theme, action: 'save', page_user: String(sessions.admin.id) });
  run("INSERT INTO site_appearance(id,version,theme,section_accents,updated_at,design) VALUES(1,1,'current',0,?,?)", now, '{"synthetic":"kept"}');
  m = await post('/admin/website/colors', colors(1, 'brick'));
  check('Save to website saves the theme and leaves fonts and styles alone', m.status === 200 && row('SELECT theme,design FROM site_appearance').theme === 'brick' && row('SELECT design FROM site_appearance').design === '{"synthetic":"kept"}');
  m = await post('/admin/website/colors', colors(1, 'cedar'));
  check('an old colors version is refused and keeps the choice', m.status === 409 && /value="cedar" checked/.test(m.text) && row('SELECT theme FROM site_appearance').theme === 'brick');

  const pw = findPlaywright('the Website screen in a browser');
  if (pw) {
    browser = await pw.chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addCookies([{ name: '__Host-imc_session', value: sessions.admin.token, domain: 'localhost', path: '/', secure: true }]);
    const p = await context.newPage(); const errors = [];
    p.on('dialog', (d) => d.accept());
    p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); }); p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(BASE + '/admin/website');
    const inner = p.frameLocator('.ws-stage iframe');
    await inner.locator('.topic-directory').waitFor();
    check('nothing in the picture has an address to go to', (await inner.locator('a[href], form[action]').count()) === 0);
    await inner.locator('.topic-directory').click();
    check('pressing a part of the picture selects it and leads nowhere', (await p.locator('[name=selected]').inputValue()) === 'topics' && p.url() === BASE + '/admin/website' && await p.locator('[data-panel=topics]').isVisible() && !(await p.locator('[data-panel=hero]').isVisible()));
    check('no script of the page is in the picture', (await inner.locator('script').count()) === 0);
    await p.locator('[data-panel=topics] input[type=checkbox]').uncheck();
    await inner.locator('.topic-directory').waitFor({ state: 'detached' });
    check('an unsaved change is drawn, and nothing is saved', saved().version === 1 && /Save to website/.test(await p.locator('[data-typed]').textContent()));
    await p.locator('[data-pick=intro]').focus();
    await p.keyboard.press('Enter');
    check('choosing from the list by keyboard goes to its choices', await p.evaluate(() => document.activeElement.id === 'part-intro'));
    await p.locator('button[data-width=phone]').click();
    check('the phone width is a real 390px page', await p.locator('.ws-stage iframe').evaluate((f) => f.contentWindow.innerWidth === 390));
    await p.locator('[data-pick=hero]').click();
    await Promise.all([p.waitForNavigation(), p.locator('#act-hero-up').click()]);
    await p.locator('.homepage-status .homepage-unsaved').waitFor();
    await p.waitForFunction(() => document.activeElement?.id === 'act-hero-up');
    check('after a move the same block is still selected and has focus', (await p.locator('[name=selected]').inputValue()) === 'hero' && await p.evaluate(() => document.activeElement.id === 'act-hero-up'));
    for (const width of [390, 1024]) {
      await p.setViewportSize({ width, height: 800 });
      check(`nothing is wider than the window at ${width}px`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto(BASE + '/admin/website/menu');
    const head = p.frameLocator('.ws-stage iframe');
    await head.locator('.site-header .nav [data-ws-row]').first().waitFor();
    await head.locator('.site-header .nav [data-ws-row]').first().click();
    check('pressing a menu link in the picture opens its fields', await p.locator('[data-row][data-current] input[name="label.0"]').isVisible() && p.url() === BASE + '/admin/website/menu');
    await p.locator('[data-add]').click();
    await p.locator('[data-row][data-current] input[type=text]').first().fill('Synthetic added');
    await p.locator('[data-row][data-current] input[type=text]').nth(1).fill('/issues/');
    await head.locator('.site-header .nav a', { hasText: 'Synthetic added' }).waitFor();
    await p.locator('[data-row][data-current] [data-move="-1"]').click();
    await head.locator('.site-header .nav a').first().filter({ hasText: 'Synthetic added' }).waitFor();
    check('a new link is drawn and moved without saving', nav().version === 1 && /Save to website/.test(await p.locator('[data-typed]').textContent()));
    await p.locator('button[data-width=phone]').click();
    await head.locator('.mobile-nav a', { hasText: 'Synthetic added' }).waitFor({ state: 'visible' });
    await Promise.all([p.waitForNavigation(), p.getByRole('button', { name: 'Save to website' }).click()]);
    check('the saved order is the listed one', JSON.parse(nav().items).map((i) => i.label).join() === 'Synthetic added,Synthetic link');
    await p.locator('[data-row][data-current] [data-remove]').click();
    await head.locator('.site-header .nav a', { hasText: 'Synthetic added' }).waitFor({ state: 'detached' });
    await Promise.all([p.waitForNavigation(), p.getByRole('button', { name: 'Save to website' }).click()]);
    check('a removed link is gone once saved', JSON.parse(nav().items).map((i) => i.label).join() === 'Synthetic link');
    // A full menu, one link swapped for another: the hidden positions stay within range, so Save works.
    const twelve = Array.from({ length: 12 }, (_, i) => ({ id: `full-${i}`, label: `Full ${i}`, href: '/news/', visible: i !== 0 }));
    run('UPDATE site_navigation SET items=?', JSON.stringify(twelve));
    await p.goto(BASE + '/admin/website/menu');
    await p.locator('[data-row][data-current] [data-remove]').click();
    await p.locator('[data-add]').click();
    await p.locator('[data-row][data-current] input[type=text]').first().fill('Swapped in');
    await p.locator('[data-row][data-current] input[type=text]').nth(1).fill('/issues/');
    await Promise.all([p.waitForNavigation(), p.getByRole('button', { name: 'Save to website' }).click()]);
    const swapped = JSON.parse(nav().items);
    check('a full menu can have a link swapped, and the new one is shown', swapped.length === 12 && swapped[11].label === 'Swapped in' && swapped[11].visible === true && swapped[11].id !== 'full-0');
    await p.goto(BASE + '/admin/website/colors');
    await p.frameLocator('.ws-stage iframe').locator('html[data-theme=brick]').waitFor();
    await p.locator('input[value=wheat]').check();
    await p.frameLocator('.ws-stage iframe').locator('html[data-theme=wheat]').waitFor();
    await p.locator('.ws-stage iframe').evaluate((f) => f.contentWindow.scrollTo(0, 400));
    await p.locator('input[value=cedar]').check();
    await p.frameLocator('.ws-stage iframe').locator('html[data-theme=cedar]').waitFor();
    await p.waitForFunction(() => document.querySelector('.ws-stage iframe').contentWindow.scrollY > 300);
    check('another color keeps the place in the picture', true);
    check('a chosen theme is drawn without saving', row('SELECT theme FROM site_appearance').theme === 'brick');
    for (const url of ['/admin/website/menu', '/admin/website/colors']) for (const width of [390, 1024]) {
      await p.setViewportSize({ width, height: 800 });
      await p.goto(BASE + url);
      check(`nothing is wider than the window at ${width}px on ${url}`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    check('no errors in the browser', errors.length === 0 || (console.log(errors), false));
    const still = await browser.newContext({ javaScriptEnabled: false });
    await still.addCookies([{ name: '__Host-imc_session', value: sessions.admin.token, domain: 'localhost', path: '/', secure: true }]);
    const q = await still.newPage(); await q.goto(BASE + '/admin/website');
    check('without JavaScript every block’s choices are shown and there is no empty picture', await q.locator('[data-panel=hero]').isVisible() && await q.locator('[data-panel=topics]').isVisible() && !(await q.locator('[data-preview]').isVisible()));
  }
  console.log(`${checks} checks passed`);
} catch (e) {
  console.error(e.message); console.error(logs.join('').slice(-2000)); process.exitCode = 1;
} finally {
  await browser?.close(); server?.kill(); db?.close(); fs.rmSync(scratch, { recursive: true, force: true });
}
