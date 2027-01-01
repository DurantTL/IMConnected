#!/usr/bin/env node
// The pictures Studio saves (issue #274): every starting idea and one design with everything in it, in all five sizes,
// compared pixel by pixel with what the editor shows, in Chromium and, when they are given, in Safari's engine and
// Firefox. Also three photos of 12 megapixels, saved again and again. Built server on a throwaway DATA_DIR with made-up
// stories and drawn pictures; nothing outside is called.
//   npm run build
//   PLAYWRIGHT_ROOT=/opt/node-tools [CHROMIUM_PATH=...] [CHROMIUM_NO_SANDBOX=1] [OTHER_BROWSERS=webkit,firefox]
//     [BIG_TIMES=10] [SIZES=wide,phone] [DESIGNS=hand,rich] [PORT=24060] [SHOTS=<folder>] node scripts/test-design-pictures.mjs
// OTHER_BROWSERS needs Playwright's own builds (PLAYWRIGHT_BROWSERS_PATH); without it that part is skipped.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { makeIdea } from '../src/lib/design-ideas.ts';
import * as D from '../src/lib/design-data.ts';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 24060);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
const SIZES = (process.env.SIZES || D.EDITOR_SIZES.join(',')).split(',');
const BIG_TIMES = Number(process.env.BIG_TIMES || 3);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-pictures-'));
let passes = 0, fails = 0, server;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log(`PASS  ${name}  ${extra}`); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withDb = (fn) => { const d = openDatabase(dataDir); try { return fn(d); } finally { d.close(); } };
const one = (sql, ...a) => withDb((d) => d.prepare(sql).get(...a));
const run = (sql, ...a) => withDb((d) => d.prepare(sql).run(...a));
const browsers = [];
process.on('uncaughtException', (e) => { console.log(logs.join('').slice(-2000)); console.log(e.stack); server?.kill(); process.exit(1); });

if (!process.env.PLAYWRIGHT_ROOT) { console.log('SKIP  the saved pictures (set PLAYWRIGHT_ROOT)'); process.exit(0); }
if (!findPlaywright('the saved pictures')) process.exit(0);
const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'node_modules', '_'));
const playwright = await import(pathToFileURL(require.resolve('playwright')).href).then((m) => m.default ?? m);

// ---------- the server and one signed-in person ----------
const cookie = randomBytes(32).toString('base64url');
{
  const d = openDatabase(dataDir);
  runMigrations(d, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  const now = Date.now();
  const id = Number(d.prepare("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES ('pictures@synthetic.invalid', 'Synthetic Person', 'admin', 'contributor', 'active', ?, ?, ?)").run(now, now, now).lastInsertRowid);
  d.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)').run(createHash('sha256').update(cookie).digest('hex'), id, now, now, now + 6 * 86400000, now);
  d.prepare("INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1").run(JSON.stringify({ on: ['designs'] }));
  d.close();
}
server = spawn(process.execPath, [path.join(ROOT, 'dist/server/entry.mjs')], {
  cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, STORY_SYNC_TEST: '1', AUTH_SECRET: 'synthetic-pictures-' + 's'.repeat(40), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', NO_PROXY: 'localhost,127.0.0.1' },
});
for (const out of [server.stdout, server.stderr]) out.on('data', (d) => logs.push(String(d)));
for (let i = 0; ; i++) { try { const r = await fetch(BASE + '/admin/login'); await r.text(); if (r.status === 200) break; } catch { /* starting */ } if (i > 150) throw new Error('the server did not start'); await sleep(100); }
const me = Number(one('SELECT id FROM users').id);

// ---------- pictures that look like photos ----------
const chromium = await playwright.chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
browsers.push(chromium);
const helper = await chromium.newPage();
/** A drawn scene: hills, a house, a tree and a sun, so that a picture cut wrongly or turned upside down is seen. */
const scene = async (w, h, tint = 0) => Buffer.from(await helper.evaluate(([w, h, tint]) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'), u = Math.min(w, h);
  const fill = (color, draw) => { g.fillStyle = color; g.beginPath(); draw(); g.fill(); };
  for (let i = 0; i < 12; i++) fill(`hsl(${205 + tint} 55% ${62 + i * 2}%)`, () => g.rect(0, (h * 0.6 * i) / 12, w, h * 0.05 + 2));
  fill('#ffe9a8', () => g.arc(w * 0.78, h * 0.2, u * 0.08, 0, 7));
  fill(`hsl(${150 + tint} 25% 45%)`, () => { g.moveTo(0, h * 0.62); g.quadraticCurveTo(w * 0.3, h * 0.35, w * 0.6, h * 0.6); g.quadraticCurveTo(w * 0.8, h * 0.45, w, h * 0.58); g.lineTo(w, h); g.lineTo(0, h); });
  fill(`hsl(${100 + tint} 40% 34%)`, () => { g.moveTo(0, h * 0.72); g.quadraticCurveTo(w * 0.5, h * 0.6, w, h * 0.74); g.lineTo(w, h); g.lineTo(0, h); });
  const x = w * 0.42, y = h * 0.52;
  fill('#efe6d2', () => g.rect(x, y, u * 0.3, u * 0.22)); fill('#8a3b2a', () => { g.moveTo(x - u * 0.03, y); g.lineTo(x + u * 0.15, y - u * 0.14); g.lineTo(x + u * 0.33, y); });
  fill('#3a4a58', () => { g.rect(x + u * 0.05, y + u * 0.05, u * 0.06, u * 0.07); g.rect(x + u * 0.19, y + u * 0.05, u * 0.06, u * 0.07); });
  fill('#5a3d26', () => g.rect(w * 0.16, h * 0.5, u * 0.03, u * 0.26)); fill('#2f5d34', () => { g.arc(w * 0.17, h * 0.46, u * 0.11, 0, 7); g.arc(w * 0.13, h * 0.52, u * 0.07, 0, 7); });
  for (let i = 0; i < 60; i++) fill(i % 3 ? '#e2574c' : '#f7d15e', () => g.arc((w * ((i * 37) % 100)) / 100, h * (0.8 + ((i * 53) % 20) / 100), u * 0.008, 0, 7));
  return c.toDataURL('image/jpeg', 0.9).split(',')[1];
}, [w, h, tint]), 'base64');
const post = async (url, body, headers = {}) => { const r = await fetch(BASE + url, { method: 'POST', body, redirect: 'manual', headers: { Cookie: `__Host-imc_session=${cookie}`, Origin: BASE, ...headers } }); return { status: r.status, loc: r.headers.get('location') ?? '', text: await r.text() }; };

const TITLE = 'Garden day at the made-up school';
const DEK = 'Members of three made-up congregations met for a long weekend of digging, planting and shared meals, and by Sunday evening the garden beside the school was ready for its first season of vegetables too';
const now = Date.now();
const draftOf = async (title, photos) => {
  const id = Number(run("INSERT INTO drafts (status, source, title, dek, section, area, author, date, body, created_at, updated_at, review_state, created_by) VALUES ('new', 'editor', ?, ?, 'news', 'churches', 'Synthetic Author', '2026-10-01', 'A made-up paragraph.', ?, ?, 'draft', ?)", title, DEK, now, now, me).lastInsertRowid);
  for (const bytes of photos) {
    const form = new FormData();
    form.set('version', String(one('SELECT updated_at FROM drafts WHERE id = ?', id).updated_at));
    form.set('op', 'upload');
    form.set('photos', new Blob([bytes], { type: 'image/jpeg' }), 'made-up.jpg');
    const r = await post(`/api/admin/drafts/${id}/photos`, form);
    if (r.status !== 303 || /e=/.test(r.loc)) throw new Error(`a photo was not taken: ${r.status} ${r.loc}`);
  }
  const keys = withDb((d) => d.prepare('SELECT media_key FROM draft_photos WHERE draft_id = ? ORDER BY position').all(id)).map((r) => r.media_key);
  return { id, keys };
};
const store = (draft, name, design) => {
  const read = D.checkDesign(design);
  if (!read.ok) throw new Error(`${name}: ${read.error}`);
  return Number(run('INSERT INTO designs (draft_id, name, data, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', draft, name, JSON.stringify(read.design), me, now, me, now).lastInsertRowid);
};
const base = (id, more) => ({ id, x: 5, y: 5, w: 30, r: 0, op: 1, blend: 'normal', ...more });
const text = (id, more) => base(id, { type: 'text', role: 'other', font: 'sourcesans', s: 3, color: '#ffffff', align: 'left', lh: 1.2, ls: 0, upper: false, ...more });

const first = await draftOf(TITLE, [await scene(1600, 1000), await scene(900, 1200, 40)]);
const [k1, k2] = first.keys;
const story = { title: TITLE, summary: DEK, site: 'IMConnected' };
const designs = [];
for (const idea of Object.keys(D.IDEAS)) designs.push([idea, store(first.id, idea, makeIdea(idea, story, k1))]);
/** Everything a design can hold: every cut-out, borders, turns, all blends, see-through layers, capitals, spacing. */
designs.push(['rich', store(first.id, 'rich', {
  v: 1, idea: '', bg: { color: '#10303a', photo: true, key: k1, z: 1.2, px: 30, py: 60, dim: 0.45, dimColor: '#06151b' },
  layers: [
    base(1, { type: 'shape', shape: 'wave', color: '#d99a3e', h: 0.4, x: -5, y: 70, w: 110, op: 0.8, blend: 'multiply' }),
    base(2, { type: 'photo', key: k2, h: 1, z: 1.4, px: 40, py: 40, mask: 'arch', border: 0, x: 62, y: 12, w: 22, r: 7 }),
    base(3, { type: 'photo', key: k1, h: 0.7, z: 1, px: 50, py: 50, mask: 'rect', border: 0.8, x: 47, y: 55, w: 20, r: -9, op: 0.9 }),
    base(4, { type: 'photo', key: k2, h: 1, z: 1, px: 50, py: 20, mask: 'burst', border: 0.6, x: 70, y: 62, w: 13, r: 0, blend: 'screen' }),
    text(5, { text: TITLE, role: 'title', font: 'fraunces', s: 6, lh: 1.05, ls: -0.01, x: 5, y: 10, w: 54 }),
    text(6, { text: DEK, role: 'summary', s: 2.2, color: '#f4efe2', lh: 1.35, x: 5, y: 40, w: 40 }),
    text(7, { text: 'September', font: 'bebas', s: 9, color: '#ffd98a', align: 'center', lh: 1, ls: 0.05, upper: true, x: 2, y: 80, w: 46, r: -4, blend: 'difference' }),
    text(8, { text: 'Bring gloves\n\nand a friend, straße', font: 'lora', s: 2, align: 'right', lh: 1.1, ls: 0.12, upper: true, x: 40, y: 3, w: 24, op: 0.75 }),
    text(9, { text: 'Averyveryverylongmadeupwordthatdoesnotfit', font: 'caveat', s: 3.5, lh: 0.9, x: 50, y: 84, w: 18, blend: 'overlay' }),
    base(10, { type: 'phone', device: 'phone', color: '#111111', scroll: 20, x: 84, y: 14, w: 14, r: 4 }),
    base(11, { type: 'shape', shape: 'ring', color: '#ff6b4a', h: 1, x: 88, y: 76, w: 10, r: 0, op: 0.6 }),
  ],
})]);

// ---------- the browsers ----------
const wanted = ['chromium', ...(process.env.OTHER_BROWSERS || '').split(',').map((s) => s.trim()).filter(Boolean)];
if (wanted.length === 1) console.log('SKIP  Safari’s engine and Firefox (set OTHER_BROWSERS=webkit,firefox and PLAYWRIGHT_BROWSERS_PATH)');
const compare = (a, b) => helper.evaluate(async ([one, two]) => {
  const load = async (data) => { const image = new Image(); image.src = `data:image/png;base64,${data}`; await image.decode(); return image; };
  const [x, y] = [await load(one), await load(two)];
  const w = x.naturalWidth, h = x.naturalHeight, grown = y.naturalWidth < w * 0.98;
  const read = (image) => { const c = new OffscreenCanvas(w, h), p = c.getContext('2d'); p.imageSmoothingQuality = 'high'; p.drawImage(image, 0, 0, ...(image === y && grown ? [w, (w * y.naturalHeight) / y.naturalWidth] : [])); return p.getImageData(0, 0, w, h).data; };
  const [p, r] = [read(x), read(y)];
  // A block of 8 by 8 pixels at a time, at the best of one pixel to any side: a browser puts each line of words on a
  // whole pixel of the screen, a picture does not, and nobody sees that.
  let total = 0, far = 0, blocks = 0, worst = 0;
  for (let y0 = 1; y0 + 9 <= h; y0 += 8) for (let x0 = 1; x0 + 9 <= w; x0 += 8) {
    let d = 999;
    for (let dy = -1; dy <= 1 && d > 2; dy++) for (let dx = -1; dx <= 1 && d > 2; dx++) {
      let sum = 0;
      for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) { const at = ((y0 + j) * w + x0 + i) * 4, to = ((y0 + j + dy) * w + x0 + i + dx) * 4; sum += Math.max(Math.abs(p[at] - r[to]), Math.abs(p[at + 1] - r[to + 1]), Math.abs(p[at + 2] - r[to + 2])); }
      d = Math.min(d, sum / 64);
    }
    total += d; blocks++; if (d > 40) far++; if (d > worst) worst = d;
  }
  return { mean: Number((total / blocks).toFixed(2)), far: Number((far / blocks).toFixed(4)), worst: Math.round(worst) };
}, [a.toString('base64'), b.toString('base64')]);

async function signedIn(browser, name, options) {
  const context = await browser.newContext({ acceptDownloads: true, ...options });
  const page = await context.newPage();
  // Safari's engine keeps a Secure cookie off a plain http address, so there it is added on the way.
  if (name === 'webkit') await page.route((u) => u.protocol === 'http:', async (route) => { try { await route.fulfill({ response: await route.fetch({ headers: { ...route.request().headers(), cookie: `__Host-imc_session=${cookie}` }, maxRedirects: 0 }) }); } catch { await route.abort().catch(() => {}); } });
  else await context.addCookies([{ name: '__Host-imc_session', value: cookie, domain: 'localhost', path: '/', secure: true }]);
  page.on('pageerror', (e) => { check(`${name}: no script errors`, false, e.message); });
  await page.addInitScript(() => { const make = URL.createObjectURL; window.__saved = []; URL.createObjectURL = (x) => { window.__saved.push(x); return make.call(URL, x); }; });
  return page;
}
const show = async (page, id, size) => {
  await page.goto(`${BASE}/admin/designs/${id}?size=${size}`);
  await page.waitForSelector('#ds-export-open:not([hidden])');
  await page.waitForSelector(`[data-design-editor] .ds-holder .ds-canvas[data-size="${size}"]`);
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.querySelectorAll('.ds-holder img')].map((i) => i.decode().catch(() => {}))); });
};
/** What the editor shows, taken in the corner of the window so that it starts on a whole pixel. Its width stays as it is. */
const editorShows = async (page) => {
  const { width, height } = await page.evaluate(() => { const r = document.querySelector('.ds-holder .ds-canvas').getBoundingClientRect(); return { width: r.width, height: r.height }; });
  const style = await page.addStyleTag({ content: `.ds-overlay{visibility:hidden!important}.ds-holder .ds-layer{outline:0!important}.ds-holder .ds-canvas{position:fixed!important;left:0;top:0;width:${width}px!important;z-index:2147483000;border-radius:0!important;box-shadow:none!important}` });
  await page.waitForTimeout(100);
  const seen = await page.screenshot({ clip: { x: 0, y: 0, width: Math.ceil(width), height: Math.ceil(height) } });
  await style.evaluate((el) => el.remove());
  return seen;
};
const save = async (page) => {
  await page.click('#ds-export-open');
  await page.click('.ds-export [data-go]');
  await page.waitForFunction(() => !/^(Loading.*)?$/.test(document.querySelector('.ds-export [data-status]').textContent), null, { timeout: 90000 });
  const said = await page.textContent('.ds-export [data-status]');
  const data = await page.evaluate(async () => { const x = window.__saved.filter((b) => b.type === 'image/png').pop(); if (!x) return ''; return new Promise((done) => { const r = new FileReader(); r.onload = () => done(r.result.split(',')[1]); r.readAsDataURL(x); }); });
  await page.click('.ds-export [data-cancel]');
  return { said, bytes: Buffer.from(data, 'base64') };
};
const FULL = { wide: [1920, 1080], phone: [1080, 1350], cover: [1650, 2200], tall: [1080, 1920], square: [1080, 1080] };
const big = await draftOf('Big photos', [await scene(4000, 3000), await scene(3000, 4000, 40), await scene(4000, 3000, 90)]);
const bigDesign = store(big.id, 'big', {
  v: 1, idea: '', bg: { color: '#ffffff', photo: true, key: big.keys[0], z: 1, px: 50, py: 50, dim: 0, dimColor: '#06151b' },
  layers: [
    base(1, { type: 'photo', key: big.keys[1], h: 0.7, z: 1, px: 50, py: 50, mask: 'arch', border: 0, x: 25, y: 20, w: 25, r: 5 }),
    base(2, { type: 'photo', key: big.keys[2], h: 0.7, z: 1, px: 50, py: 50, mask: 'rect', border: 0, x: 60, y: 20, w: 25, r: 10 }),
    text(3, { text: 'Made-up words', font: 'lora', x: 5, y: 80, w: 40 }),
  ],
});

for (const name of wanted) {
  console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
  const browser = name === 'chromium' ? chromium : await playwright[name].launch({ env: { ...process.env } });
  if (browser !== chromium) browsers.push(browser);
  for (const size of SIZES) {
    // The screen's pixels are made as fine as the picture's, so the editor's own drawing is seen at the picture's size.
    const plain = await signedIn(browser, name, { viewport: { width: 1400, height: 1000 } });
    await show(plain, designs[0][1], size);
    const width = await plain.evaluate(() => document.querySelector('.ds-holder .ds-canvas').getBoundingClientRect().width);
    await plain.context().close();
    const page = await signedIn(browser, name, { viewport: { width: 1400, height: 1000 }, deviceScaleFactor: FULL[size][0] / width });
    for (const [design, id] of designs) {
      if (process.env.DESIGNS && !process.env.DESIGNS.split(',').includes(design)) continue;
      await show(page, id, size);
      const seen = await editorShows(page);
      const got = await save(page);
      const [w, h] = got.bytes.length ? [got.bytes.readUInt32BE(16), got.bytes.readUInt32BE(20)] : [0, 0];
      const diff = got.bytes.length ? await compare(got.bytes, seen) : { mean: 999, far: 1 };
      check(`${name}: ${design}, ${size}, is what the editor shows`, /Saved/.test(got.said) && w === FULL[size][0] && h === FULL[size][1] && diff.mean < 2.5 && diff.far < 0.005, `${got.said} ${w}x${h} ${JSON.stringify(diff)}`);
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, `${name}-${design}-${size}-saved.png`), got.bytes); fs.writeFileSync(path.join(SHOTS, `${name}-${design}-${size}-editor.png`), seen); }
    }
    await page.context().close();
  }
  // Three photos of 12 megapixels, each time in a page that has not loaded them yet.
  const page = await signedIn(browser, name, { viewport: { width: 1400, height: 1000 } });
  let right = 0;
  let seen;
  for (let i = 0; i < BIG_TIMES; i++) {
    await show(page, bigDesign, 'wide');
    seen ??= await editorShows(page);
    const got = await save(page);
    const diff = got.bytes.length ? await compare(got.bytes, seen) : { mean: 999, far: 1 };
    if (/Saved/.test(got.said) && diff.mean < 3 && diff.far < 0.02) right++;
    else console.log(`      picture ${i + 1}: ${got.said} ${JSON.stringify(diff)}`);
    if (SHOTS && i === 0) fs.writeFileSync(path.join(SHOTS, `${name}-big-saved.png`), got.bytes);
  }
  check(`${name}: three photos of 12 megapixels are there every time`, right === BIG_TIMES, `${right} of ${BIG_TIMES}`);
  await page.context().close();
}

for (const browser of browsers) await browser.close();
server.kill();
await sleep(300);
fs.rmSync(dataDir, { recursive: true, force: true });
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
