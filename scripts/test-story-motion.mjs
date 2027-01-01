// Issue #198: story reading and photo motion: the reading progress bar, the photo viewer's grow and return, the
// carousel's position mark, entrances for pull quotes, fact boxes and timeline entries, and the Feature photo's settle.
// Built server on a throwaway DATA_DIR with synthetic stories and generated pictures; no external requests (Google
// Fonts are blocked). Run `npm run build` first. SHOTS=<dir> also saves before-and-after screenshots and filmstrips.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { findPlaywright } from './test-browser.mjs';

const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || '/workspace/.tools/browser', 'package.json'));
const { chromium } = findPlaywright('this suite') ?? process.exit(0);
const ROOT = process.cwd(), PORT = process.env.PORT || '4878', BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.SHOTS || '';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-story-motion-'));
let db, server, browser, checks = 0; const logs = [], failed = [];
const check = (name, ok, detail) => {
  if (ok) { checks++; console.log('PASS ' + name); return; }
  if (process.env.KEEP_GOING) { failed.push(name); console.log('FAIL ' + name + (detail ? ` :: ${detail}` : '')); return; }
  assert.fail(name + (detail ? ` :: ${detail}` : ''));
};
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => createHash('sha256').update(s).digest('hex');

// A made-up picture with a grid, a circle and a dark corner, so any wrong crop, stretch or turn shows.
const crc = (bytes) => { let n = 0xffffffff; for (const b of bytes) { n ^= b; for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; } return (n ^ 0xffffffff) >>> 0; };
const chunk = (type, bytes) => { const d = Buffer.concat([Buffer.from(type), bytes]), len = Buffer.alloc(4), sum = Buffer.alloc(4); len.writeUInt32BE(bytes.length); sum.writeUInt32BE(crc(d)); return Buffer.concat([len, d, sum]); };
function picture(width, height, hue) {
  const palette = [[20, 110, 120], [200, 120, 50], [70, 90, 150], [90, 130, 70], [150, 70, 90], [110, 100, 60]];
  const [r, g, b] = palette[hue % palette.length];
  const pixels = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = y * (width * 3 + 1) + x * 3 + 1;
    const circle = (x - width * 0.3) ** 2 + (y - height * 0.45) ** 2 < (Math.min(width, height) * 0.25) ** 2;
    const corner = x < width * 0.2 && y < height * 0.2;
    const line = x % 100 < 8 || y % 100 < 8 ? 60 : 0;
    const color = corner ? [15, 20, 25] : circle ? [245, 225, 150] : [r + line, g + line, b + line];
    pixels[at] = color[0]; pixels[at + 1] = color[1]; pixels[at + 2] = color[2];
  }
  const size = Buffer.alloc(13); size.writeUInt32BE(width); size.writeUInt32BE(height, 4); size[8] = 8; size[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', size), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}
// The same picture as a JPEG with an EXIF "turn a quarter" note (orientation 6), made in the browser.
async function turnedJpeg(page, png) {
  const data = await page.evaluate(async (b64) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; c.getContext('2d').drawImage(img, 0, 0);
    return c.toDataURL('image/jpeg', 0.92).split(',')[1];
  }, png.toString('base64'));
  const jpeg = Buffer.from(data, 'base64');
  const exif = Buffer.from([0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);
  return Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
}

const sentence = (i) => `Made-up paragraph ${i} about a gathering that never happened, written only so that there is something long enough to read and to scroll through on a phone or a wide screen, with no real person or place in it at all.`;
const paragraphs = (from, n) => Array.from({ length: n }, (_, i) => sentence(from + i)).join('\n\n');
const modules = [
  { id: 'a', type: 'text', text: paragraphs(1, 6) },
  { id: 'q', type: 'pullquote', text: 'A made-up sentence worth pulling out.', attribution: 'A synthetic speaker' },
  { id: 'b', type: 'text', text: paragraphs(7, 5) },
  { id: 'f', type: 'factbox', heading: 'Made-up facts', items: ['First invented fact', 'Second invented fact', 'Third invented fact'] },
  { id: 'c', type: 'text', text: paragraphs(12, 5) },
  { id: 't', type: 'timeline', heading: 'A made-up timeline', entries: Array.from({ length: 6 }, (_, i) => ({ label: `Step ${i + 1}`, text: `Something invented happened at step ${i + 1}.` })) },
  { id: 'qa', type: 'qa', items: [{ question: 'Is any of this real?', answer: 'No, all of it is made up.' }] },
  { id: 'd', type: 'text', text: `${paragraphs(17, 6)}\n\n[A made-up link](https://example.invalid/) closes the story.` },
];
const longBody = modules.filter((m) => m.type === 'text').map((m) => m.text).join('\n\n');

try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
    args: ['--host-resolver-rules=MAP fonts.googleapis.com ~NOTFOUND, MAP fonts.gstatic.com ~NOTFOUND', ...(process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [])] });
  const maker = await browser.newPage();
  db = openDatabase(scratch); runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  const now = Date.now(), run = (sql, ...v) => db.prepare(sql).run(...v);
  run('INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?)', 'git_adopted_at', String(now), now);
  const userId = Number(run("INSERT INTO users(email,name,role,status,created_at,updated_at, access) VALUES('admin@synthetic.invalid','Synthetic admin','admin','active',?,?,'full')", now, now).lastInsertRowid);
  const token = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)', sha(token), userId, now, now, now + 3600000);
  const day = (n) => new Date(now - n * 86400000).toISOString().slice(0, 10);
  const add = (slug, title, { body = paragraphs(1, 4), photos = [], layout = 'one', design = 'standard', blocks = [], age = 2 } = {}) => {
    const id = Number(run("INSERT INTO stories (slug,title,dek,section,area,author,date,body,status,source,published_at,updated_at,draft,church,photo_layout,story_design,story_blocks) VALUES (?,?,'A made-up summary of a made-up story.','news','churches','Synthetic Author',?,?,'live','editor',?,?,0,'Synthetic Church',?,?,?)",
      slug, title, day(age), body, now, now, layout, design, JSON.stringify(blocks)).lastInsertRowid);
    fs.mkdirSync(path.join(scratch, 'media', 'stories', slug), { recursive: true });
    const gallery = [];
    photos.forEach((p, i) => {
      const bytes = p.bytes || picture(p.w || 1600, p.h || 900, p.hue ?? i);
      const rel = `stories/${slug}/${sha(slug + i)}.${p.ext || 'png'}`;
      if (!p.missing) fs.writeFileSync(path.join(scratch, 'media', rel), bytes);
      run('INSERT INTO story_photos(story_id,position,kind,path,alt,sha256,bytes,focal_x,focal_y,zoom,fit,fit_fill) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', id, i, i ? 'gallery' : 'lead', rel, `Made-up picture ${i + 1}.`, sha(bytes), bytes.length, p.x ?? 50, p.y ?? 50, p.zoom ?? 1, p.fit || 'cover', 'paper');
      if (!i) run('UPDATE stories SET image=?, image_alt=?, rev=rev+1 WHERE id=?', `/media/${rel}`, 'Made-up picture 1.', id);
      else gallery.push([`/media/${rel}`, `Made-up picture ${i + 1}.`]);
    });
    run('UPDATE stories SET photos=?, photo_alts=?, rev=rev+1 WHERE id=?', JSON.stringify(gallery.map((g) => g[0])), JSON.stringify(gallery.map((g) => g[1])), id);
    return id;
  };
  add('synthetic-long', 'A long made-up story with a quote, facts and a timeline', { body: longBody, blocks: modules, photos: [{}, { w: 1200, h: 900, hue: 1 }, { w: 1200, h: 900, hue: 2 }] });
  add('synthetic-short', 'A short made-up note', { body: paragraphs(1, 2), photos: [{}] });
  add('synthetic-carousel', 'A made-up story told in six pictures', { layout: 'carousel', photos: Array.from({ length: 6 }, (_, i) => ({ w: 1200, h: 800, hue: i })) });
  add('synthetic-crop', 'A made-up story with a zoomed crop', { photos: [{ x: 22, y: 30, zoom: 1.6 }] });
  add('synthetic-contain', 'A made-up story with a whole tall picture', { photos: [{ w: 800, h: 1200, fit: 'contain' }] });
  add('synthetic-turned', 'A made-up story with a turned photograph', { photos: [{ bytes: await turnedJpeg(maker, picture(1200, 800, 3)), ext: 'jpg' }] });
  add('synthetic-missing', 'A made-up story whose picture file is gone', { photos: [{ missing: true }] });
  add('synthetic-feature', 'A made-up feature story', { design: 'feature', body: longBody, photos: [{ w: 2000, h: 1200, x: 35, y: 60, zoom: 1.2 }, { w: 1200, h: 800, hue: 2 }] });
  add('synthetic-feature-whole', 'A made-up feature with the whole picture', { design: 'feature', photos: [{ w: 2000, h: 1200, fit: 'contain' }] });
  add('synthetic-essay', 'A made-up photo essay', { design: 'photoEssay', photos: [{ w: 1800, h: 1100 }, { w: 1400, h: 900, hue: 1 }, { w: 900, h: 1300, hue: 2 }] });
  add('synthetic-many', 'A made-up story with many pictures', { layout: 'mosaic', photos: Array.from({ length: 6 }, (_, i) => ({ w: 1000, h: 700, hue: i })) });
  {
    const bytes = picture(1400, 900, 4), s = sha(bytes);
    const content = JSON.stringify({ title: 'A made-up page', description: 'About nothing real.', body: paragraphs(1, 3), blocks: [], photos: [{ id: 1, sha: s, ext: 'png', alt: 'A made-up picture.', caption: '', credit: '', focalX: 50, focalY: 50, zoom: 1, fit: 'cover', fitFill: 'paper' }] });
    const id = Number(run('INSERT INTO pages (slug,content,live,live_slug,live_content,published_at,first_published_at,next_photo_id,created_at,updated_at) VALUES (?,?,1,?,?,?,?,2,?,?)', 'made-up-page', content, 'made-up-page', content, now, now, now, now).lastInsertRowid);
    fs.mkdirSync(path.join(scratch, 'uploads', 'pages', String(id)), { recursive: true });
    fs.writeFileSync(path.join(scratch, 'uploads', 'pages', String(id), `${s}.png`), bytes);
  }

  server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: ROOT, env: { ...process.env, HOST: '127.0.0.1', PORT, DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-motion-auth-' + 's'.repeat(40), AGENT_API_TOKEN: '', PUBLISH_TOKEN: '', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(String(d))); server.stderr.on('data', (d) => logs.push(String(d)));
  let ready = false; for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/admin/login'); ready = true; break; } catch { await delay(100); } }
  check('isolated built server starts', ready);

  const errors = [];
  const open = async (options = {}, init) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'no-preference', ...options });
    if (init) await context.addInitScript(init);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`${page.url()} ${e.message}`));
    return { context, page };
  };
  const frame = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 60))));
  const go = async (page, slug) => { await page.goto(slug.startsWith('/') ? BASE + slug : `${BASE}/stories/${slug}/`, { waitUntil: 'load' }); await frame(page); };
  const scrollNow = (page, y) => page.evaluate((v) => scrollTo({ top: v, behavior: 'instant' }), y);

  /* ---------- 1. Reading progress ---------- */
  const barState = (page) => page.evaluate(() => {
    const bar = document.querySelector('.reading-progress');
    if (!bar) return { present: false, shown: false, p: 0 };
    const m = new DOMMatrix(getComputedStyle(bar.firstElementChild).transform);
    return { present: true, shown: getComputedStyle(bar).display !== 'none', p: +m.a.toFixed(3), hidden: bar.getAttribute('aria-hidden'), native: bar.classList.contains('is-native'), inline: bar.firstElementChild.style.transform, pe: getComputedStyle(bar).pointerEvents, h: bar.offsetHeight, header: Number(getComputedStyle(document.querySelector('.site-header')).zIndex), z: Number(getComputedStyle(bar).zIndex) };
  });
  const textAt = (page, p) => page.evaluate((v) => { const t = document.getElementById('article-body'); const top = t.getBoundingClientRect().top + scrollY; return top + (t.offsetHeight - innerHeight) * v; }, p);
  const measureAlong = async (page) => {
    const out = [];
    for (const p of [0, 0.25, 0.5, 1]) { await scrollNow(page, await textAt(page, p)); await frame(page); out.push((await barState(page)).p); }
    await scrollNow(page, 0); await frame(page); out.push((await barState(page)).p);
    await scrollNow(page, 1e6); await frame(page); out.push((await barState(page)).p);
    return out;
  };
  const follows = (v) => Math.abs(v[0]) < 0.02 && Math.abs(v[1] - 0.25) < 0.03 && Math.abs(v[2] - 0.5) < 0.03 && Math.abs(v[3] - 1) < 0.02 && v[4] < 0.01 && v[5] > 0.99;
  for (const [label, init] of [['scroll-driven', null], ['fallback', () => { const real = CSS.supports.bind(CSS); CSS.supports = (...a) => (/timeline/.test(a.join()) ? false : real(...a)); }]]) {
    for (const viewport of [{ width: 320, height: 640 }, { width: 1280, height: 800 }]) {
      const { context, page } = await open({ viewport }, init || undefined);
      await go(page, 'synthetic-long');
      const s = await barState(page);
      check(`progress (${label}, ${viewport.width}): a 3px decorative bar under the header, ignored by the pointer`, s.shown && s.hidden === 'true' && s.h === 3 && s.pe === 'none' && s.z < s.header && s.native === (label === 'scroll-driven'), JSON.stringify(s));
      const along = await measureAlong(page);
      check(`progress (${label}, ${viewport.width}): empty above the text, follows it, full at its end and stays full`, follows(along), JSON.stringify(along));
      if (label === 'scroll-driven') check(`progress (${viewport.width}): with scroll-driven animations no script writes the bar`, (await barState(page)).inline === '');
      await context.close();
    }
  }
  {
    const { context, page } = await open();
    await go(page, 'synthetic-short');
    check('progress: none on a story under two minutes', !(await barState(page)).present);
    await page.setViewportSize({ width: 1280, height: 3000 }); await go(page, 'synthetic-long');
    check('progress: none when the text is shorter than two windows', !(await barState(page)).shown, JSON.stringify(await barState(page)));
    await page.setViewportSize({ width: 1280, height: 700 }); await frame(page);
    check('progress: it appears when the window becomes short enough, without a reload', (await barState(page)).shown);
    // A focused link right at the top of the window keeps its place clear.
    await scrollNow(page, await textAt(page, 0.3)); await frame(page);
    await page.evaluate(() => { const a = document.querySelector('#article-body a'); a.focus({ preventScroll: true }); scrollTo({ top: a.getBoundingClientRect().top + scrollY - 2, behavior: 'instant' }); });
    await frame(page);
    const covering = await barState(page);
    await page.evaluate(() => document.activeElement.blur()); await frame(page);
    check('progress: it steps aside for a focused control at the top and comes back', !covering.shown && (await barState(page)).shown, JSON.stringify(covering));
    await page.evaluate(() => document.getElementById('article-body').focus({ preventScroll: true })); await frame(page);
    check('progress: focus on the whole text (the "Read the story" link) does not hide it', (await barState(page)).shown);
    await page.emulateMedia({ media: 'print' });
    check('progress: not printed', !(await barState(page)).shown);
    await page.emulateMedia({ media: 'screen', reducedMotion: 'reduce' }); await frame(page);
    check('progress: hidden with reduced motion, also when switched on while reading', !(await barState(page)).shown);
    await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' }); await frame(page);
    check('progress: still drawn in forced colours', await page.evaluate(() => { const c = getComputedStyle(document.querySelector('.reading-progress > span')).backgroundColor; return c !== 'rgba(0, 0, 0, 0)' && c !== getComputedStyle(document.body).backgroundColor; }));
    await page.emulateMedia({ forcedColors: 'none' });
    const colours = [];
    for (const theme of ['', 'wheat', 'cedar', 'brick']) colours.push(await page.evaluate((t) => { if (t) document.documentElement.dataset.theme = t; const probe = document.createElement('i'); probe.style.color = 'var(--brand-text)'; document.body.append(probe); const want = getComputedStyle(probe).color; probe.remove(); return [getComputedStyle(document.querySelector('.reading-progress > span')).backgroundColor, want]; }, theme));
    check('progress: coloured by the brand token in every theme', colours.every(([a, b]) => a === b), JSON.stringify(colours));
    await context.close();
  }

  /* ---------- 2. Opening and closing a photo ---------- */
  // Everything the flight leaves behind.
  const left = (page) => page.evaluate(() => ({ layers: document.querySelectorAll('.photo-flight').length, away: document.querySelectorAll('img.is-away').length, flying: document.querySelectorAll('.is-flying').length, open: !!document.querySelector('dialog.viewer[open]') }));
  const clean = (s) => !s.layers && !s.away && !s.flying;
  const flights = (page) => page.evaluate(() => document.getAnimations().filter((a) => a.effect?.target?.closest?.('.photo-flight, dialog.viewer') && a.playState === 'running').length);
  // Stop every flight animation at `at` (0 to 1) so it can be measured.
  const hold = (page, at) => page.evaluate((v) => document.getAnimations().forEach((a) => { if (a.effect?.target?.closest?.('.photo-flight, dialog.viewer')) { a.pause(); a.currentTime = a.effect.getTiming().duration * Math.min(v, 0.9999); } }), at);
  // Freeze the flight from the very first frame: pause as soon as it is created.
  const FREEZE = () => { const animate = Element.prototype.animate; window.__frozen = false; Element.prototype.animate = function (...args) { const a = animate.apply(this, args); if (window.__frozen && this.closest?.('.photo-flight')) a.pause(); return a; }; };
  const shot = async (page, box) => (await page.screenshot({ clip: box, animations: 'allow' })).toString('base64');
  const difference = (page, a, b) => maker.evaluate(async ([x, y]) => {
    const read = async (s) => { const img = new Image(); img.src = 'data:image/png;base64,' + s; await img.decode(); const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(0, 0, c.width, c.height).data; };
    const [p, q] = [await read(x), await read(y)];
    let sum = 0; for (let i = 0; i < p.length; i += 4) sum += Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]);
    return sum / (p.length / 4 * 3);
  }, [a, b]);
  const thumbBox = (page, selector) => page.evaluate((sel) => { const link = document.querySelector(sel); const a = link.getBoundingClientRect(), b = link.querySelector('img').getBoundingClientRect(); return { x: Math.max(a.left, b.left), y: Math.max(a.top, b.top), width: Math.min(a.right, b.right) - Math.max(a.left, b.left), height: Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) }; }, selector);
  const inset = (b) => ({ x: Math.ceil(b.x) + 6, y: Math.ceil(b.y) + 6, width: Math.floor(b.width) - 14, height: Math.floor(Math.min(b.height, 560)) - 14 });
  const LEAD = '.article a[data-photo]';

  for (const [slug, label, width] of [['synthetic-short', 'a plain photo', 1280], ['synthetic-crop', 'a zoomed, off-centre crop', 1280], ['synthetic-crop', 'a zoomed crop on a small phone', 320], ['synthetic-contain', 'a whole tall picture', 768], ['synthetic-turned', 'a turned photograph', 1024], ['synthetic-long', 'a laid-out story', 390], ['/pages/made-up-page/', 'a page under /pages/', 1280]]) {
    const { context, page } = await open({ viewport: { width, height: 800 } }, FREEZE);
    await go(page, slug);
    await page.locator(LEAD).first().scrollIntoViewIfNeeded(); await delay(200);
    const clip = inset(await thumbBox(page, LEAD));
    await page.mouse.move(0, 0);
    const before = await shot(page, clip);
    await page.evaluate(() => { window.__frozen = true; });
    await page.locator(LEAD).first().focus(); await page.keyboard.press('Enter');
    await page.evaluate(() => { document.activeElement.blur(); }); // no focus ring in the comparison
    await hold(page, 0);
    // The viewer is dark from the start; take its shade and controls away to see where the flying copy is drawn.
    const chrome = await page.addStyleTag({ content: 'dialog.viewer, dialog.viewer::backdrop { background: transparent !important; } .viewer > :not(.viewer-stage):not(.photo-flight) { visibility: hidden !important; }' });
    const first = await shot(page, clip);
    const diff = await difference(page, before, first);
    check(`opening ${label} (${width}px): the first frame is the photo as it was on the page`, diff < 6, `mean difference ${diff.toFixed(2)}`);
    await chrome.evaluate((n) => n.remove());
    await hold(page, 1);
    const ends = await page.evaluate(() => { const c = document.querySelector('.photo-flight-box > img').getBoundingClientRect(), s = document.querySelector('.viewer-img').getBoundingClientRect(); return { c: [c.x, c.y, c.width, c.height], s: [s.x, s.y, s.width, s.height] }; });
    check(`opening ${label}: the last frame is the large photo`, ends.c.every((v, i) => Math.abs(v - ends.s[i]) < 1.5), JSON.stringify(ends));
    let undistorted = true;
    for (const at of [0.2, 0.5, 0.8]) { await hold(page, at); undistorted &&= await page.evaluate(() => { const i = document.querySelector('.photo-flight-box > img'), r = i.getBoundingClientRect(); return Math.abs(r.width / r.height - i.naturalWidth / i.naturalHeight) < 0.02; }); }
    check(`opening ${label}: the picture is never stretched on the way`, undistorted);
    await context.close();
  }

  // Ordinary use, at normal speed.
  {
    const { context, page } = await open();
    await go(page, 'synthetic-many');
    const links = page.locator(LEAD);
    await page.evaluate(() => { window.__runs = []; const animate = Element.prototype.animate; Element.prototype.animate = function (frames, options) { window.__runs.push({ d: options.duration, keys: [...new Set(frames.flatMap((f) => Object.keys(f)))] }); return animate.call(this, frames, options); }; });
    await links.first().focus(); await page.keyboard.press('Enter');
    check('opening: the viewer and its Close button are ready at once', await page.evaluate(() => !!document.querySelector('dialog.viewer[open]') && document.activeElement?.classList.contains('viewer-close')));
    await frame(page);
    check('opening: the flying copy never takes the pointer', await page.evaluate(() => { const l = document.querySelector('.photo-flight'); if (!l) return false; const r = document.querySelector('.viewer-img').getBoundingClientRect(); return !document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2).closest('.photo-flight'); }));
    await delay(700);
    const runs = await page.evaluate(() => window.__runs);
    check('opening: 320ms, transform and opacity only', runs.length >= 2 && runs.every((r) => r.d === 320 && r.keys.every((k) => ['transform', 'opacity', 'offset', 'easing', 'composite'].includes(k))), JSON.stringify(runs));
    check('opening: nothing is left over, the large photo is showing', clean(await left(page)) && await page.evaluate(() => getComputedStyle(document.querySelector('.viewer-img')).opacity === '1' && [...document.querySelectorAll('*')].every((e) => getComputedStyle(e).willChange === 'auto')));
    // Read in the same task as the press (focus and the page are back at once), then after one frame (the copy).
    const closing = await page.evaluate(() => new Promise((done) => {
      document.querySelector('.viewer-close').click();
      const at = { open: !!document.querySelector('dialog.viewer[open]'), back: document.activeElement === document.querySelector('.article a[data-photo]'), scroll: !document.documentElement.classList.contains('viewer-open') };
      requestAnimationFrame(() => requestAnimationFrame(() => done({ ...at, copy: !!document.querySelector('.photo-flight.is-return .photo-flight-box'), pe: getComputedStyle(document.querySelector('.photo-flight') || document.body).pointerEvents })));
    }));
    check('closing: closed, focus back and the page free at once, while the photo travels back', !closing.open && closing.back && closing.copy && closing.pe === 'none' && closing.scroll, JSON.stringify(closing));
    await delay(600);
    check('closing: nothing is left over', clean(await left(page)));
    // Opened by a press that doesn't focus the link (Safari's clicks don't): closing still puts the focus on the photo.
    const refocused = await page.evaluate(() => {
      const link = document.querySelector('.article a[data-photo]');
      document.querySelector('.share button, .share a').focus();
      link.click();
      document.querySelector('.viewer-close').click();
      return document.activeElement === link;
    });
    check('closing: focus goes to the photo even when it did not have it before', refocused);
    await delay(700);
    // Arrows, then close on a photo that is on the page: it returns to that one, focus to the opener.
    await links.first().click(); await delay(500); await page.keyboard.press('ArrowRight');
    check('the arrow keys still change photo and the position is said', /\(2 of 6\)/.test(await page.locator('.viewer-count').textContent()));
    await page.locator('.viewer-close').click(); await frame(page);
    const second = await page.evaluate(() => { const b = document.querySelector('.photo-flight-box'); return { box: !!b, away: [...document.querySelectorAll('.article a[data-photo] img')].findIndex((i) => i.classList.contains('is-away')), focus: [...document.querySelectorAll('.article a[data-photo]')].indexOf(document.activeElement) }; });
    check('closing on another photo returns it to its own place; focus goes to the one that was opened', second.box && second.away === 1 && second.focus === 0, JSON.stringify(second));
    await delay(500);
    // Zoom still works straight away, and ends the flight.
    await links.first().click(); await page.keyboard.press('+'); 
    const zoomed = await left(page);
    await delay(300);
    check('a zoom during the movement happens at once and ends it', clean(zoomed) && zoomed.open && await page.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector('.viewer-img')).transform).a > 1.4 && getComputedStyle(document.querySelector('.viewer-img')).opacity === '1'), JSON.stringify(zoomed));
    await page.keyboard.press('Escape'); await delay(500);
    check('closing a zoomed photo leaves nothing behind', clean(await left(page)));
    // Escape while it is still arriving, a quick double press, reopening while it is still returning.
    await links.first().click(); await page.keyboard.press('Escape');
    let s = await left(page);
    check('Escape during the movement closes at once', !s.open && !s.away && !s.flying, JSON.stringify(s));
    await delay(500);
    check('...and leaves nothing behind', clean(await left(page)));
    await links.first().dblclick(); await delay(800);
    s = await left(page);
    check('a quick double press leaves a consistent page', clean(s), JSON.stringify(s));
    if (s.open) await page.keyboard.press('Escape');
    await delay(500);
    await links.first().click(); await delay(450); await page.keyboard.press('Escape'); await links.first().click();
    s = await left(page);
    check('opening again while the photo is still returning: one flight, the viewer open', s.open && s.layers <= 1 && s.away <= 1, JSON.stringify(s));
    await delay(600);
    check('...and nothing left behind', clean(await left(page)));
    await page.keyboard.press('Escape'); await delay(500);
    // A photo that is no longer in view: only the dark fades.
    await links.first().click(); await delay(450);
    await page.keyboard.press('End'); // the last photo, further down the page
    await page.setViewportSize({ width: 1280, height: 420 }); await delay(200);
    await page.locator('.viewer-close').click(); await frame(page);
    s = await page.evaluate(() => ({ layer: !!document.querySelector('.photo-flight.is-return'), box: !!document.querySelector('.photo-flight-box'), y: scrollY }));
    check('closing on a photo that is out of view only fades', s.layer && !s.box, JSON.stringify(s));
    await delay(500);
    check('...and leaves nothing behind', clean(await left(page)));
    // Scrolling while it returns ends it, so it never lands in the wrong place.
    await page.setViewportSize({ width: 1280, height: 800 });
    await links.first().scrollIntoViewIfNeeded(); await links.first().click(); await delay(450); await page.locator('.viewer-close').click(); await page.mouse.wheel(0, 500); await delay(120);
    check('scrolling during the return ends it', clean(await left(page)), JSON.stringify(await left(page)));
    await links.first().scrollIntoViewIfNeeded(); await links.first().click(); await page.evaluate(() => dispatchEvent(new Event('pagehide')));
    s = await left(page);
    check('leaving the page during a movement tidies it (nothing frozen for Back)', clean(s), JSON.stringify(s));
    await context.close();
  }
  {
    // The picture never arrived, or is still on its way: the viewer opens as before, with only the fade.
    const { context, page } = await open();
    await go(page, 'synthetic-missing');
    await page.locator(LEAD).first().click({ force: true });
    let s = await page.evaluate(() => ({ open: !!document.querySelector('dialog.viewer[open]'), box: !!document.querySelector('.photo-flight-box') }));
    check('a photo that failed to load opens with no flying copy, the dark at once', s.open && !s.box && await page.evaluate(() => getComputedStyle(document.querySelector('dialog.viewer')).backgroundColor !== 'rgba(0, 0, 0, 0)'), JSON.stringify(s));
    await page.keyboard.press('Escape'); await delay(500);
    check('...and closes cleanly', clean(await left(page)) && !(await left(page)).open);
    await page.route(/\/media\/stories\/synthetic-crop\//, async (route) => { await delay(2500); await route.continue().catch(() => {}); });
    await page.goto(`${BASE}/stories/synthetic-crop/`, { waitUntil: 'domcontentloaded' }); await delay(300);
    await page.locator(LEAD).first().click({ force: true });
    s = await page.evaluate(() => ({ open: !!document.querySelector('dialog.viewer[open]'), box: !!document.querySelector('.photo-flight-box') }));
    check('a slow photo opens at once with no flying copy', s.open && !s.box, JSON.stringify(s));
    await context.close();
  }
  {
    const { context, page } = await open();
    await go(page, 'synthetic-short');
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await page.evaluate(() => document.querySelector('.article a[data-photo]').click());
    await frame(page);
    check('a pinch-zoomed page only fades', await page.evaluate(() => window.visualViewport.scale > 1.5 && !document.querySelector('.photo-flight') && !!document.querySelector('dialog.viewer[open]')));
    await context.close();
  }
  {
    const { context, page } = await open({ reducedMotion: 'reduce' });
    await go(page, 'synthetic-short');
    await page.locator(LEAD).first().click();
    const s = await left(page), n = await flights(page);
    await page.keyboard.press('Escape');
    check('reduced motion: the viewer opens and closes with no movement or fade', s.open && clean(s) && n === 0 && clean(await left(page)) && await page.evaluate(() => document.getAnimations().length === 0), JSON.stringify([s, n]));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.locator(LEAD).first().click(); await page.emulateMedia({ reducedMotion: 'reduce' }); await delay(60);
    check('reduced motion switched on mid-movement ends it', clean(await left(page)));
    await context.close();
  }

  /* ---------- 3. Carousel ---------- */
  const where = (page) => page.evaluate(() => { const mark = document.querySelector('.photos-carousel-mark'), thumb = mark?.firstElementChild, count = document.querySelector('.photos-carousel-count'), t = document.querySelector('[data-carousel-track]'); return mark && { words: count.textContent, live: count.getAttribute('aria-live'), at: Math.round((thumb.getBoundingClientRect().x - mark.getBoundingClientRect().x) / thumb.getBoundingClientRect().width), share: +(thumb.getBoundingClientRect().width / mark.getBoundingClientRect().width).toFixed(3), hidden: mark.getAttribute('aria-hidden'), left: t.scrollLeft, taller: thumb.offsetHeight > parseFloat(getComputedStyle(mark, '::before').height), numbers: getComputedStyle(document.querySelector('[data-carousel-slide]'), '::after').content, stop: getComputedStyle(document.querySelector('[data-carousel-slide]')).scrollSnapStop }; });
  for (const width of [320, 390, 768, 1024, 1280]) {
    const { context, page } = await open({ viewport: { width, height: 800 } });
    await go(page, 'synthetic-carousel');
    let s = await where(page);
    check(`carousel ${width}: "1 of 6" with a mark a sixth wide at the start, thicker than its line`, s.words === '1 of 6' && s.at === 0 && Math.abs(s.share - 1 / 6) < 0.01 && s.hidden === 'true' && s.taller && s.live === 'polite' && s.numbers === 'none' && s.stop === 'always', JSON.stringify(s));
    await page.getByRole('button', { name: 'Next photo' }).click(); await delay(900);
    s = await where(page);
    check(`carousel ${width}: Next moves the mark and the words together`, s.words === '2 of 6' && s.at === 1 && s.live === 'polite', JSON.stringify(s));
    check(`carousel ${width}: no sideways page scroll`, await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    if (width === 390) {
      await page.locator('.photos-slide a').nth(1).focus(); await page.keyboard.press('ArrowRight'); await frame(page);
      s = await where(page);
      check('carousel: with focus following onto the photo, only the photo is announced', s.words === '3 of 6' && s.live === 'off', JSON.stringify(s));
      await delay(1100);
      check('carousel: the counter is polite again afterwards', (await where(page)).live === 'polite');
      const at = (await where(page)).left; await delay(2500);
      check('carousel: it never moves by itself', (await where(page)).left === at);
      const rest = () => page.evaluate(() => [...document.querySelectorAll('[data-carousel-slide]')].map((s) => +Number(getComputedStyle(s).opacity).toFixed(2)));
      check('carousel: the photo at rest is fully opaque', (await rest())[2] === 1, JSON.stringify(await rest()));
      await page.evaluate(() => { const t = document.querySelector('[data-carousel-track]'); t.style.scrollSnapType = 'none'; t.style.scrollBehavior = 'auto'; t.scrollLeft += t.clientWidth / 2; }); await frame(page);
      const mid = await rest();
      check('carousel: half way through a swipe both photos are partly faded, never gone', mid[2] < 0.95 && mid[3] < 0.95 && mid[2] >= 0.4 && mid[3] >= 0.4, JSON.stringify(mid));
      await page.emulateMedia({ reducedMotion: 'reduce' }); await frame(page);
      check('carousel: reduced motion has no fading and no smooth movement', (await rest()).every((o) => o === 1) && await page.evaluate(() => getComputedStyle(document.querySelector('.photos-carousel-mark > span')).transitionDuration === '0s'));
    }
    await context.close();
  }
  {
    // The mark follows a swipe. (How far one flick travels is the browser's own momentum; `scroll-snap-stop: always`
    // asks for one photo, which the synthetic flick here does not reliably obey, so only the style is checked.)
    const { context, page } = await open({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
    await go(page, 'synthetic-carousel');
    await page.locator('[data-carousel-track]').scrollIntoViewIfNeeded(); await delay(300);
    const box = await page.locator('[data-carousel-track]').boundingBox();
    const cdp = await context.newCDPSession(page);
    // A finger flicked from right to left, most of the way across.
    const y = Math.round(box.y + 60), from = Math.round(box.x + box.width - 25), to = Math.round(box.x + 25);
    const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await touch('touchStart', from);
    for (let i = 1; i <= 5; i++) { await touch('touchMove', from + (to - from) * i / 5); await delay(8); }
    await touch('touchEnd');
    await delay(1200);
    const s = await where(page);
    check('carousel: a swipe moves on, and the mark and words follow', s.at >= 1 && s.words === `${s.at + 1} of 6`, JSON.stringify(s));
    await context.close();
  }
  {
    const { context, page } = await open({ viewport: { width: 390, height: 800 }, javaScriptEnabled: false });
    await page.goto(`${BASE}/stories/synthetic-carousel/`);
    const s = await page.evaluate(() => ({ n: [...document.querySelectorAll('[data-carousel-slide]')].map((e) => [getComputedStyle(e, '::after').content, e.getAttribute('aria-label')]), mark: !!document.querySelector('.photos-carousel-mark'), o: getComputedStyle(document.querySelector('[data-carousel-slide]')).opacity }));
    check('carousel without JavaScript: every photo shows its number, nothing fades', s.n.length === 6 && s.n[1][1] === 'Photo 2 of 6' && s.n.every(([c]) => /attr|Photo/.test(c)) && !s.mark && s.o === '1', JSON.stringify(s));
    await context.close();
  }

  /* ---------- 4. Entrances for quotes, facts and timeline entries ---------- */
  const held = (page) => page.evaluate(() => [...document.querySelectorAll('#article-body [data-motion]')].map((e) => e.className || e.tagName));
  {
    const { context, page } = await open();
    await context.addInitScript(() => { window.__runs = []; const animate = Element.prototype.animate; Element.prototype.animate = function (frames, options) { if (options.delay !== undefined) window.__runs.push({ who: this.className || this.tagName, keys: [...new Set(frames.flatMap((f) => Object.keys(f)))], d: options.duration }); return animate.call(this, frames, options); }; });
    await go(page, 'synthetic-long');
    const waiting = await held(page);
    check('quote, fact box and each timeline entry wait below; text and questions do not', waiting.length === 8 && waiting.filter((c) => c === 'LI').length === 6, JSON.stringify(waiting));
    const layout = () => page.evaluate(() => [document.documentElement.scrollHeight, ...[...document.querySelectorAll('#article-body > *, .story-timeline li')].map((e) => e.offsetTop)].join());
    const before = await layout();
    for (let y = 0; y < 12000; y += 350) { await scrollNow(page, y); await delay(50); }
    await delay(1200);
    const runs = await page.evaluate(() => window.__runs.filter((r) => /pullquote|factbox|LI/.test(r.who)));
    check('they rise once, 600ms, transform and opacity only', runs.length >= 6 && runs.every((r) => r.d === 600 && r.keys.every((k) => ['transform', 'opacity'].includes(k))), JSON.stringify(runs.slice(0, 3)));
    check('no layout shift: everything keeps its place before and after', await layout() === before && (await held(page)).length === 0);
    const n = await page.evaluate(() => window.__runs.length);
    await scrollNow(page, 0); await delay(100); await scrollNow(page, 6000); await delay(200);
    check('and not a second time', await page.evaluate(() => window.__runs.length) === n);
    await go(page, `/stories/synthetic-long/?again=1`);
    await page.evaluate(() => window.find('A made-up sentence worth pulling out')); await frame(page);
    check('found with find-in-page, a waiting quote is readable at once', await page.evaluate(() => Number(getComputedStyle(document.querySelector('.story-pullquote')).opacity) >= 0.7));
    await page.evaluate(() => dispatchEvent(new Event('beforeprint')));
    check('printing releases them all', (await held(page)).length === 0);
    await context.close();
  }
  {
    const { context, page } = await open({ javaScriptEnabled: false });
    await page.goto(`${BASE}/stories/synthetic-long/`);
    check('without JavaScript quote, facts and timeline are in place and visible', await page.evaluate(() => [...document.querySelectorAll('.story-pullquote, .story-factbox, .story-timeline li')].every((e) => getComputedStyle(e).transform === 'none' && getComputedStyle(e).opacity === '1')));
    await context.close();
  }

  /* ---------- 5. The Feature photo settles once ---------- */
  const settle = (page) => page.evaluate(() => { const img = document.querySelector('.design-opener img'); const a = img?.getAnimations()[0]; return { has: !!a, name: a?.animationName, total: a?.effect.getTiming().duration, from: a?.effect.getKeyframes()[0].transform, link: getComputedStyle(img.parentElement).transform }; });
  {
    const { context, page } = await open();
    await context.addInitScript(() => { window.__lcp = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp.push({ tag: e.element?.tagName, src: e.url, at: e.startTime, size: e.size }); }).observe({ type: 'largest-contentful-paint', buffered: true }); });
    await page.goto(`${BASE}/stories/synthetic-feature/`, { waitUntil: 'commit' });
    await page.waitForFunction(() => document.querySelector('.design-opener img'));
    const s = await settle(page);
    check('Feature: the opening photo settles from 4% larger in under 2 seconds; its link never moves', s.has && s.name === 'opener-settle' && s.total <= 2000 && s.from === 'scale(1.04)' && s.link === 'none', JSON.stringify(s));
    // Never an empty edge: the picture covers its frame at every moment.
    const covers = [];
    for (const at of [0, 0.3, 0.7, 1]) covers.push(await page.evaluate((v) => { const img = document.querySelector('.design-opener img'), a = img.getAnimations()[0]; if (a) { a.pause(); a.currentTime = a.effect.getTiming().duration * Math.min(v, 0.9999); } const i = img.getBoundingClientRect(), f = img.parentElement.getBoundingClientRect(); return i.left <= f.left + 0.5 && i.top <= f.top + 0.5 && i.right >= f.right - 0.5 && i.bottom >= f.bottom - 0.5 && getComputedStyle(img.parentElement).overflow === 'hidden' && getComputedStyle(img).scale === '1.2'; }, at));
    check('Feature: the frame is filled all the way, and the saved crop zoom is kept', covers.every(Boolean), JSON.stringify(covers));
    await page.evaluate(() => document.querySelector('.design-opener img').getAnimations().forEach((a) => a.play()));
    await delay(2300);
    check('Feature: afterwards it is at rest and nothing runs', await page.evaluate(() => document.querySelector('.design-opener img').getAnimations().length === 0 && getComputedStyle(document.querySelector('.design-opener img')).transform === 'none'));
    const lcp = await page.evaluate(() => window.__lcp);
    check('Feature: the opening photo is the largest paint, not held back by the settle', lcp.at(-1)?.tag === 'IMG' && lcp.at(-1).at < 1500, JSON.stringify(lcp));
    await page.goto(`${BASE}/stories/synthetic-short/`); await page.goBack({ waitUntil: 'load' }); await frame(page);
    check('Feature: coming back does not settle it again', await page.evaluate(() => { const a = document.querySelector('.design-opener img').getAnimations()[0]; return !a || a.playState === 'finished'; }));
    // Together with the page transition from a card, then Back and Forward: one shared photo, nothing left behind.
    await page.setViewportSize({ width: 1280, height: 1000 });
    await go(page, '/news/');
    await page.locator('a.card[href="/stories/synthetic-feature/"]').first().click(); await page.waitForURL(/synthetic-feature\/$/); await delay(2400);
    const rest = () => page.evaluate(() => [...document.querySelectorAll('*')].every((e) => getComputedStyle(e).viewTransitionName !== 'story-photo') && [...document.querySelectorAll('.design-opener img')].every((i) => ['none', 'matrix(1, 0, 0, 1, 0, 0)'].includes(getComputedStyle(i).transform) && getComputedStyle(i).opacity === '1') && !document.querySelector('.photo-flight, img.is-away'));
    check('from a card with the page transition: the Feature photo ends at rest', await rest());
    await page.locator('.design-opener-frame').click(); await delay(100); await page.keyboard.press('Escape');
    await page.goBack(); await delay(500); await page.goForward(); await delay(900);
    check('...and after the viewer, Back and Forward', await rest());
    await page.setViewportSize({ width: 1280, height: 800 });
    await go(page, 'synthetic-feature-whole');
    check('Feature: a whole-photo opening is never enlarged', await page.evaluate(() => getComputedStyle(document.querySelector('.design-opener img')).transform === 'none'));
    for (const slug of ['synthetic-essay', 'synthetic-short']) { await go(page, slug); check(`${slug}: no settle outside the Feature design`, await page.evaluate(() => [...document.querySelectorAll('.article figure img')].every((i) => !i.getAnimations().length))); }
    await page.emulateMedia({ reducedMotion: 'reduce' }); await go(page, 'synthetic-feature');
    check('Feature: still with reduced motion', !(await settle(page)).has);
    await page.emulateMedia({ reducedMotion: 'no-preference', media: 'print' }); await go(page, 'synthetic-feature');
    check('Feature: still in print', !(await settle(page)).has);
    await context.close();
  }

  /* ---------- 6. Not in an administrator's preview ---------- */
  {
    const { context, page } = await open();
    await context.addCookies([{ name: '__Host-imc_session', value: token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    await page.goto(`${BASE}/admin/appearance`, { waitUntil: 'load' });
    await page.locator('select[name="story"]').selectOption('synthetic-long');
    const [preview] = await Promise.all([context.waitForEvent('page'), page.locator('button[name="page"][value="story"]').click()]);
    await preview.waitForLoadState('load'); await delay(300);
    const s = await preview.evaluate(() => ({ url: location.pathname, article: !!document.querySelector('.article #article-body'), bar: !!document.querySelector('.reading-progress'), held: document.querySelectorAll('#article-body [data-motion]').length }));
    check('the administrator preview of a story has no progress bar and no module entrances', s.article && !s.bar && !s.held, JSON.stringify(s));
    await context.close();
  }

  /* ---------- 7. Pictures for the owner ---------- */
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    for (const width of [390, 1280]) for (const slug of ['synthetic-long', 'synthetic-carousel', 'synthetic-feature']) {
      const { context, page } = await open({ viewport: { width, height: 844 } });
      await go(page, slug);
      if (slug === 'synthetic-long') await scrollNow(page, await textAt(page, 0.4));
      if (slug === 'synthetic-carousel') { await page.getByRole('button', { name: 'Next photo' }).click(); await page.locator('.photos-carousel-bar').scrollIntoViewIfNeeded(); }
      await delay(2200);
      await page.screenshot({ path: path.join(SHOTS, `after-${slug.replace('synthetic-', '')}-${width}.png`) });
      await context.close();
    }
  }

  check('no page errors', !errors.length, errors.join('\n'));
  if (failed.length) assert.fail(`${failed.length} checks failed:\n${failed.join('\n')}`);
  console.log(`\nAll ${checks} checks passed.`);
} catch (error) {
  console.error(error);
  if (logs.length) console.error(logs.join('').slice(-2000));
  process.exitCode = 1;
} finally {
  await browser?.close();
  server?.kill();
  db?.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
