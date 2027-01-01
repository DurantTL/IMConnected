// Issue #197: page transitions, card-to-story photo, entrances and interaction feedback.
// Built server on a throwaway DATA_DIR with synthetic stories and generated photos; no external requests
// (Google Fonts are blocked). Run `npm run build` first. SHOTS=<dir> also saves screenshots and filmstrips.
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
const ROOT = process.cwd(), PORT = process.env.PORT || '4877', BASE = `http://localhost:${PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-site-motion-'));
let db, server, browser, checks = 0; const logs = [], failed = [];
const check = (name, ok, detail) => {
  if (ok) { checks++; console.log('PASS ' + name); return; }
  if (process.env.KEEP_GOING) { failed.push(name); console.log('FAIL ' + name + (detail ? ` :: ${detail}` : '')); return; }
  assert.fail(name + (detail ? ` :: ${detail}` : ''));
};
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => createHash('sha256').update(s).digest('hex');

// A made-up picture with bands and a circle, so a morph or a crop is visible in a filmstrip.
const crc = (bytes) => { let n = 0xffffffff; for (const b of bytes) { n ^= b; for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; } return (n ^ 0xffffffff) >>> 0; };
const chunk = (type, bytes) => { const d = Buffer.concat([Buffer.from(type), bytes]), len = Buffer.alloc(4), sum = Buffer.alloc(4); len.writeUInt32BE(bytes.length); sum.writeUInt32BE(crc(d)); return Buffer.concat([len, d, sum]); };
function picture(width, height, hue) {
  const palette = [[20, 110, 120], [200, 120, 50], [70, 90, 150], [90, 130, 70]];
  const [r, g, b] = palette[hue % palette.length];
  const pixels = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = y * (width * 3 + 1) + x * 3 + 1;
    const circle = (x - width * 0.3) ** 2 + (y - height * 0.45) ** 2 < (height * 0.28) ** 2;
    const stripe = ((x + y) / 40 | 0) % 2 ? 18 : 0;
    const color = circle ? [245, 225, 150] : y > height * 0.72 ? [r >> 1, g >> 1, b >> 1] : [r + stripe, g + stripe, b + stripe];
    pixels[at] = color[0]; pixels[at + 1] = color[1]; pixels[at + 2] = color[2];
  }
  const size = Buffer.alloc(13); size.writeUInt32BE(width); size.writeUInt32BE(height, 4); size[8] = 8; size[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', size), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

// Runs in every document before its own scripts: records what the browser's transition did.
const PROBE = () => {
  if (location.protocol === 'about:') return;
  const log = (entry) => { const all = JSON.parse(sessionStorage.getItem('probe') || '[]'); all.push({ path: location.pathname, ...entry }); sessionStorage.setItem('probe', JSON.stringify(all)); };
  addEventListener('pageswap', (e) => log({ type: 'swap', transition: !!e.viewTransition, sent: sessionStorage.getItem('imc.vt') }));
  addEventListener('pagereveal', () => { const img = document.querySelector('.article > figure img'); log({ type: 'state', sent: sessionStorage.getItem('imc.vt'), img: img && [img.complete, img.naturalWidth, img.getBoundingClientRect().top, img.getBoundingClientRect().width, img.getAttribute('src')], y: scrollY }); });
  addEventListener('pagereveal', (e) => {
    if (!e.viewTransition) { log({ type: 'reveal', transition: false }); window.__probed = true; return; }
    const vt = e.viewTransition;
    vt.ready.then(() => {
      const named = [...document.querySelectorAll('*')].map((el) => getComputedStyle(el).viewTransitionName).filter((n) => n && n !== 'none');
      const animations = document.documentElement.getAnimations({ subtree: true }).map((a) => a.effect.pseudoElement).filter(Boolean);
      const durations = document.documentElement.getAnimations({ subtree: true }).filter((a) => a.effect.pseudoElement).map((a) => a.effect.getTiming().duration);
      log({ type: 'reveal', transition: true, ready: true, named, animations, durations });
      window.__probed = true;
    }, (error) => { log({ type: 'reveal', transition: true, ready: false, error: String(error) }); window.__probed = true; });
  });
};

try {
  db = openDatabase(scratch); runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  const now = Date.now(), run = (sql, ...v) => db.prepare(sql).run(...v);
  run('INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?)', 'git_adopted_at', String(now), now);
  const userId = Number(run("INSERT INTO users(email,name,role,status,created_at,updated_at, access) VALUES('admin@synthetic.invalid','Synthetic admin','admin','active',?,?,'full')", now, now).lastInsertRowid);
  const token = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)', sha(token), userId, now, now, now + 3600000);
  const day = (n) => new Date(now - n * 86400000).toISOString().slice(0, 10);
  const ins = db.prepare("INSERT INTO stories (slug,title,dek,section,area,author,date,body,status,source,published_at,updated_at,draft,featured,church) VALUES (?,?,?,?,?,'Synthetic Author',?,?,'live','editor',?,?,0,?,?)");
  const body = Array.from({ length: 8 }, (_, i) => `A made-up paragraph number ${i + 1} about a gathering that never happened, long enough to scroll.`).join('\n\n');
  const add = (slug, title, section, area, age, { photo, featured = 0, focus, announcement, size = [1200, 750] } = {}) => {
    const id = Number(ins.run(slug, title, 'A made-up summary of a made-up story.', section, area, day(age), body, now, now, featured, 'Synthetic Church').lastInsertRowid);
    if (announcement) run('UPDATE stories SET announcement=?, rev=rev+1 WHERE id=?', JSON.stringify(announcement), id);
    if (photo !== undefined) {
      const png = picture(size[0], size[1], photo), rel = `stories/${slug}/${sha(slug)}.png`;
      fs.mkdirSync(path.join(scratch, 'media', 'stories', slug), { recursive: true }); fs.writeFileSync(path.join(scratch, 'media', rel), png);
      const f = { x: 50, y: 50, zoom: 1, ...focus };
      run('INSERT INTO story_photos(story_id,position,kind,path,alt,sha256,bytes,focal_x,focal_y,zoom) VALUES(?,0,\'lead\',?,?,?,?,?,?,?)', id, rel, 'A made-up picture.', sha(png), png.length, f.x, f.y, f.zoom);
      run('UPDATE stories SET image=?, image_alt=?, rev=rev+1 WHERE id=?', `/media/${rel}`, 'A made-up picture.', id);
    }
    return id;
  };
  const ids = [];
  ids.push(add('synthetic-panel', 'Synthetic featured panel story', 'features', '', 1, { photo: 3, featured: 1 }));
  ids.push(add('synthetic-lead', 'Synthetic lead story about a community garden', 'news', 'churches', 2, { photo: 0, featured: 1, focus: { x: 30, y: 40, zoom: 1.4 } }));
  ids.push(add('synthetic-second', 'Synthetic second story', 'news', 'conference', 3, { photo: 1 }));
  ids.push(add('synthetic-nophoto', 'Synthetic story without a photo', 'news', 'conference', 4));
  ids.push(add('synthetic-fourth', 'Synthetic fourth story', 'features', '', 5, { photo: 2 }));
  for (let i = 0; i < 8; i++) ids.push(add(`synthetic-news-${i}`, `Synthetic news ${i}`, 'news', 'churches', 8 + i, { photo: i }));
  for (let i = 0; i < 4; i++) add(`synthetic-youth-${i}`, `Synthetic youth ${i}`, 'youth', 'pathfinders', 20 + i, { photo: i });
  for (let i = 0; i < 16; i++) add(`synthetic-older-${i}`, `Synthetic older news ${i}`, 'news', 'churches', 40 + i);
  for (let i = 0; i < 3; i++) add(`synthetic-kids-${i}`, `Synthetic kids ${i}`, 'kids', '', 25 + i, { photo: i + 1 });
  add('synthetic-flyer', 'Synthetic flyer gathering', 'news', 'conference', 0, { photo: 1, size: [600, 900], announcement: { kind: 'event', eventDate: day(-9), location: 'Synthetic Hall', links: [] } });
  {
    const png = picture(900, 600, 2), rel = `stories/synthetic-lead/${sha('second')}.png`;
    fs.writeFileSync(path.join(scratch, 'media', rel), png);
    run("INSERT INTO story_photos(story_id,position,kind,path,alt,sha256,bytes,focal_x,focal_y,zoom) VALUES(?,1,'gallery',?,?,?,?,50,50,1)", ids[1], rel, 'A second made-up picture.', sha(png), png.length);
    run('UPDATE stories SET rev=rev+1 WHERE id=?', ids[1]);
  }
  // The lead story is also in the latest issue, so it is on the home page twice.
  run('INSERT INTO newsletter_issues(number,date,title,created_at,updated_at) VALUES(7,?,\'Synthetic issue\',?,?)', day(1), now, now);
  run('UPDATE stories SET newsletter_issue=7, newsletter_position=1, rev=rev+1 WHERE id=?', ids[1]);
  run('UPDATE stories SET newsletter_issue=7, newsletter_position=2, rev=rev+1 WHERE id=?', ids[2]);

  server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: ROOT, env: { ...process.env, HOST: '127.0.0.1', PORT, DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-motion-auth-' + 's'.repeat(40), AGENT_API_TOKEN: '', PUBLISH_TOKEN: '', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(String(d))); server.stderr.on('data', (d) => logs.push(String(d)));
  let ready = false; for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/admin/login'); ready = true; break; } catch { await delay(100); } }
  check('isolated built server starts', ready);
  if (process.env.DEBUG_LINKS) console.log([...(await (await fetch(BASE + '/')).text()).matchAll(/href="(\/stories\/[^"]*lead[^"]*)"/g)].map((m) => m[1]));
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, // Google Fonts are blocked by name, not with request routing: routing turns the browser cache off.
    args: ['--host-resolver-rules=MAP fonts.googleapis.com ~NOTFOUND, MAP fonts.gstatic.com ~NOTFOUND', ...(process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [])] });

  const errors = [];
  const open = async (options = {}, { blockScripts = false, probe = true } = {}) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'no-preference', ...options });
    // Astro inlines small scripts, so "blocked" also removes every script element from the page.
    if (blockScripts) {
      await context.route(/\/_astro\/.*\.js$/, (route) => route.abort());
      await context.route((url) => url.origin === BASE && !url.pathname.startsWith('/_astro/'), async (route) => {
        const response = await route.fetch();
        const type = response.headers()['content-type'] || '';
        if (!type.includes('text/html')) return route.fulfill({ response });
        return route.fulfill({ response, body: (await response.text()).replace(/<script\b[\s\S]*?<\/script>/g, '') });
      });
    }
    if (probe && options.javaScriptEnabled !== false) await context.addInitScript(PROBE);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`${page.url()} ${e.message}`));
    return { context, page };
  };
  const probe = (page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('probe') || '[]'));
  // `pagereveal` (the first rendering) can come after `load`, so wait until this page has logged its own before emptying the
  // log; otherwise that late entry counts as part of what is tested next.
  const resetProbe = async (page) => { await page.waitForFunction(() => window.__probed, null, { timeout: 8000 }); await page.evaluate(() => sessionStorage.removeItem('probe')); };
  const revealed = async (page, at) => { await page.waitForFunction((p) => JSON.parse(sessionStorage.getItem('probe') || '[]').some((e) => e.type === 'reveal' && e.path === p), at, { timeout: 8000 }); return (await probe(page)).filter((e) => e.type === 'reveal' && e.path === at).at(-1); };
  // Every element of the page, with what a reader could be missing.
  const unreadable = (page) => page.evaluate(() => [...document.querySelectorAll('main, main *')].filter((el) => Number(getComputedStyle(el).opacity) < 0.6 || (el.matches('[data-reveal], .block-head, .cta') && getComputedStyle(el).visibility === 'hidden')).map((el) => el.className));
  const moved = (page) => page.evaluate(() => document.querySelectorAll('[data-motion]').length);
  const entrances = (page) => page.evaluate(() => document.getAnimations().filter((a) => a.effect?.target?.matches?.('[data-motion]') && a.playState === 'running').length);
  // Entrances are set up just after the first paint.
  const settled = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 80))));
  const go = async (page, url) => { await page.goto(url, { waitUntil: 'load' }); await settled(page); };
  const PAGES = ['/', '/news/', '/stories/synthetic-lead/', '/issues/', '/announcements/', '/search/', '/submit/'];

  // 1. Without JavaScript, and with the page scripts blocked: everything is there, in place.
  for (const [label, options, how] of [['with JavaScript off', { javaScriptEnabled: false }, {}], ['with the scripts blocked', {}, { blockScripts: true }]]) {
    const { context, page } = await open(options, how);
    const bad = [];
    for (const url of PAGES) {
      await page.goto(BASE + url, { waitUntil: 'load' });
      if (options.javaScriptEnabled !== false) await settled(page);
      if ((await unreadable(page)).length || await moved(page)) bad.push(url);
      if (await page.evaluate(() => [...document.querySelectorAll('main [data-reveal]')].some((el) => getComputedStyle(el).transform !== 'none'))) bad.push(url + ' transform');
    }
    check(`${label} every public page is fully visible and nothing is moved`, !bad.length, bad.join());
    await context.close();
  }
  {
    const { context, page } = await open();
    await context.addInitScript(() => { window.IntersectionObserver = class { constructor() { throw new Error('synthetic failure'); } }; });
    await go(page, BASE + '/');
    check('if the entrance script fails, nothing is hidden or moved', !(await unreadable(page)).length && await moved(page) === 0);
    errors.length = 0; // that failure was the point
    await context.close();
  }
  const served = await (await fetch(BASE + '/')).text();
  check('the server HTML and public CSS never start content at opacity 0', !/opacity:\s*0(?![.\d])[^}]*}[^<]*\[data-reveal/.test(served) && !/\[data-reveal\][^{}]*\{[^}]*opacity:\s*0(?![.\d])/.test(served));

  // 2. Sampled during the load and while scrolling: no frame has an unreadable element.
  {
    const { context, page } = await open();
    await context.addInitScript(() => {
      window.__lowest = 1; window.__firstScreenMoved = 0;
      const sample = () => {
        for (const el of document.querySelectorAll('main, main *')) {
          const o = Number(getComputedStyle(el).opacity);
          let effective = o; for (let p = el.parentElement; p; p = p.parentElement) effective *= Number(getComputedStyle(p).opacity);
          if (effective < window.__lowest) window.__lowest = effective;
          if (el.hasAttribute('data-motion') && scrollY === 0 && el.getBoundingClientRect().top - 16 < innerHeight - 1) window.__firstScreenMoved++;
        }
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await go(page, BASE + '/'); await delay(700);
    check('nothing on the first screen is ever held or animated in', await page.evaluate(() => window.__firstScreenMoved) === 0);
    for (let y = 0; y < 5000; y += 300) { await page.evaluate((v) => scrollTo(0, v), y); await delay(60); }
    await delay(900);
    const lowest = await page.evaluate(() => window.__lowest);
    check('no frame during load or scrolling had any content below 0.69 opacity (never 0)', lowest >= 0.69, String(lowest));
    await context.close();
  }

  // 3. Entrances: below the fold only, once, staggered at most 60ms apart for five items.
  {
    const { context, page } = await open();
    await go(page, BASE + '/');
    const start = await page.evaluate(() => ({ held: document.querySelectorAll('[data-motion]').length, above: [...document.querySelectorAll('[data-motion]')].filter((el) => el.getBoundingClientRect().top - 16 < innerHeight - 1).length,
      }));
    const lcp = await page.evaluate(() => new Promise((done) => new PerformanceObserver((list) => { const e = list.getEntries().at(-1); done({ tag: e.element?.tagName, held: !!e.element?.closest('[data-motion]'), time: e.startTime }); }).observe({ type: 'largest-contentful-paint', buffered: true })));
    start.lcpHeld = lcp.held;
    check('blocks below the fold wait a little lower; the first screen and its photos do not', start.held > 6 && start.above === 0 && !start.lcpHeld, JSON.stringify(start));
    await page.evaluate(() => { window.__runs = []; const animate = Element.prototype.animate; Element.prototype.animate = function (frames, options) { if (options.delay !== undefined) window.__runs.push({ delay: options.delay, duration: options.duration, keys: [...new Set(frames.flatMap((f) => Object.keys(f)))] }); return animate.call(this, frames, options); }; });
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight / 2)); await delay(150);
    check('scrolling to them runs a visible rise', await entrances(page) > 0 || (await page.evaluate(() => window.__runs.length)) > 0);
    for (let y = 0; y < 8000; y += 500) { await page.evaluate((v) => scrollTo(0, v), y); await delay(80); }
    await delay(1000);
    const runs = await page.evaluate(() => window.__runs);
    check('each entrance takes 600ms and changes only transform and opacity', runs.length > 3 && runs.every((r) => r.duration === 600 && r.keys.every((k) => ['transform', 'opacity'].includes(k))), JSON.stringify(runs.slice(0, 4)));
    check('the stagger is 60ms apart and never more than five deep', runs.every((r) => r.delay <= 240 && r.delay % 60 === 0) && runs.some((r) => r.delay === 60));
    check('afterwards nothing is left moved and no will-change stays', await moved(page) === 0 && await page.evaluate(() => [...document.querySelectorAll('main *')].every((el) => getComputedStyle(el).willChange === 'auto')));
    const before = await page.evaluate(() => window.__runs.length);
    for (const y of [0, 2000, 0, 4000]) { await page.evaluate((v) => scrollTo(0, v), y); await delay(100); }
    check('they play once per page view', await page.evaluate(() => window.__runs.length) === before);
    await context.close();
  }

  // A short block reached by a jump is already well in view: it rises but never dims.
  {
    const { context, page } = await open();
    await context.addInitScript(() => addEventListener('DOMContentLoaded', () => { const d = document.createElement('div'); d.id = 'short'; d.setAttribute('data-reveal', ''); d.style.height = '40px'; d.textContent = 'A short synthetic block'; document.querySelector('main').append(d); }));
    await go(page, BASE + '/');
    await page.evaluate(() => {
      window.__dim = []; window.__lowestShort = 1;
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, options) { if (Number(frames[0].opacity) < 1) window.__dim.push([this.id || this.className, Math.round(this.getBoundingClientRect().top), innerHeight]); return animate.call(this, frames, options); };
      const short = document.getElementById('short');
      const sample = () => { window.__lowestShort = Math.min(window.__lowestShort, Number(getComputedStyle(short).opacity)); requestAnimationFrame(sample); };
      sample();
      scrollTo(0, scrollY + short.getBoundingClientRect().top - innerHeight / 2);
    });
    await delay(900);
    const dim = await page.evaluate(() => window.__dim);
    check('a short block well inside the screen never dims', await page.evaluate(() => window.__lowestShort) === 1 && dim.every(([, top, height]) => top >= height - 96), `${await page.evaluate(() => window.__lowestShort)} ${JSON.stringify(dim)}`);
    await context.close();
  }

  // 4. Reduced motion, from the start and switched on mid-animation; hidden tabs; printing; keyboard focus.
  {
    const { context, page } = await open({ reducedMotion: 'reduce' });
    await go(page, BASE + '/');
    check('reduced motion: nothing is held or animating', await moved(page) === 0 && await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' || a.playState === 'paused').length) === 0);
    const card = page.locator('.hero-side .card').first(); await card.hover(); await delay(200);
    check('reduced motion: hovering zooms and lifts nothing', await card.evaluate((c) => getComputedStyle(c.querySelector('.media img') || c).transform === 'none') && await page.locator('.header-submit').evaluate(async (b) => { b.dispatchEvent(new MouseEvent('mouseover')); return getComputedStyle(b).translate === 'none'; }));
    await resetProbe(page);
    await card.click(); await page.waitForURL(/\/stories\//); await delay(200);
    const log = await probe(page);
    check('reduced motion: the next page loads with no view transition', log.filter((e) => e.type === 'reveal').every((e) => !e.transition) && log.filter((e) => e.type === 'swap').every((e) => !e.transition), JSON.stringify(log));
    await context.close();
  }
  {
    const { context, page } = await open();
    await go(page, BASE + '/');
    await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; scrollTo(0, 900); }); await page.waitForFunction(() => document.getAnimations().some((a) => a.effect?.target?.hasAttribute('data-motion') && a.playState === 'running'));
    await page.emulateMedia({ reducedMotion: 'reduce' }); await delay(60);
    const after = await page.evaluate(() => ({ held: document.querySelectorAll('[data-motion]').length, running: document.getAnimations().filter((a) => a.playState !== 'finished').length, moved: [...document.querySelectorAll('main [data-reveal], main .cta')].filter((el) => getComputedStyle(el).transform !== 'none').length }));
    check('switching reduced motion on mid-animation stops it all at once', after.held === 0 && after.running === 0 && after.moved === 0, JSON.stringify(after));
    await page.emulateMedia({ reducedMotion: 'no-preference' }); await go(page, BASE + '/');
    await page.emulateMedia({ media: 'print' });
    check('print: waiting entrances are not moved on paper', await page.evaluate(() => [...document.querySelectorAll('[data-motion]')].every((el) => getComputedStyle(el).transform === 'none' && getComputedStyle(el).opacity === '1')) && await page.locator('.site-header').evaluate((h) => getComputedStyle(h).viewTransitionName === 'none'));
    await page.emulateMedia({ media: 'screen' });
    await page.evaluate(() => dispatchEvent(new Event('beforeprint')));
    check('starting to print releases every waiting block', await moved(page) === 0);
    await page.reload({ waitUntil: 'load' }); await settled(page);
    check('a reload restores the place without replaying entrances', await moved(page) === 0);
    await go(page, BASE + '/?fresh=1');
    for (let i = 0; i < 40; i++) await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => ({ inHeld: !!document.activeElement.closest('[data-motion]'), outline: getComputedStyle(document.activeElement).outlineStyle, duration: getComputedStyle(document.activeElement).transitionProperty }));
    check('keyboard focus is visible at once and never inside a waiting block', !focused.inHeld && focused.outline !== 'none' && !focused.duration.includes('outline'), JSON.stringify(focused));
    await context.close();
  }
  {
    const { context, page } = await open();
    await context.addInitScript(() => Object.defineProperty(Document.prototype, 'hidden', { get: () => true }));
    await go(page, BASE + '/');
    check('a hidden tab holds and animates nothing', await moved(page) === 0);
    await context.close();
  }

  // 5. Page transitions: card to story, back, forward, reload, middle click. A tall window, so the
  // story's opening photo is on screen when the story opens.
  {
    const { context, page } = await open({ viewport: { width: 1280, height: 1100 } });
    await page.goto(BASE + '/', { waitUntil: 'load' });
    check('the lead story is on the home page twice', await page.locator('main a.card[href="/stories/synthetic-lead/"]').count() >= 2);
    await resetProbe(page);
    await page.locator('main a.card[href="/stories/synthetic-lead/"]').first().click();
    let r = await revealed(page, '/stories/synthetic-lead/');
    check('card to story: the transition runs with exactly one shared photo', r.ready && r.named.filter((n) => n === 'story-photo').length === 1 && r.animations.includes('::view-transition-group(story-photo)'), JSON.stringify(r));
    check('the whole transition, photo included, takes 200ms', r.durations.every((d) => d === 200), JSON.stringify(r.durations));
    await delay(500);
    check('the names are cleared when the transition ends', await page.evaluate(() => [...document.querySelectorAll('*')].every((el) => getComputedStyle(el).viewTransitionName !== 'story-photo')));
    check('after the navigation the title is the story, focus is at the top and the page is at the top', await page.title().then((t) => t.startsWith('Synthetic lead story')) && await page.evaluate(() => document.activeElement === document.body && scrollY === 0));

    await resetProbe(page); await page.goBack();
    r = await revealed(page, '/');
    check('back: the photo returns to one card', r.ready && r.named.filter((n) => n === 'story-photo').length === 1 && r.animations.includes('::view-transition-group(story-photo)'), JSON.stringify(await probe(page)));
    await delay(500);
    await resetProbe(page); await page.goForward();
    r = await revealed(page, '/stories/synthetic-lead/');
    check('forward: the photo travels again with a single name', r.ready && r.named.filter((n) => n === 'story-photo').length === 1, JSON.stringify(await probe(page)));
    await delay(400);
    await resetProbe(page); await page.reload({ waitUntil: 'load' }); await delay(200);
    check('reload: no transition and no name', (await probe(page)).filter((e) => e.type === 'reveal').every((e) => !e.transition));

    // The second copy of the same story (in the latest issue) travels just as well.
    await page.goto(BASE + '/', { waitUntil: 'load' }); await resetProbe(page);
    const second = page.locator('main a.card[href="/stories/synthetic-lead/"]').nth(1);
    await second.scrollIntoViewIfNeeded(); await delay(900);
    const position = await page.evaluate(() => scrollY);
    await second.click();
    r = await revealed(page, '/stories/synthetic-lead/');
    check('the second copy of a repeated story also shares one photo', r.ready && r.named.filter((n) => n === 'story-photo').length === 1, JSON.stringify(r));
    await delay(500); await resetProbe(page); await page.goBack(); r = await revealed(page, '/'); await delay(600);
    check('back restores the scroll position and names at most one photo', r.ready && r.named.filter((n) => n === 'story-photo').length <= 1 && Math.abs(await page.evaluate(() => scrollY) - position) < 40, `${position} ${await page.evaluate(() => scrollY)}`);

    // Middle click opens a tab and leaves this page alone.
    await page.goto(BASE + '/', { waitUntil: 'load' }); await resetProbe(page);
    const opened = context.waitForEvent('page');
    await page.locator('main a.card[href="/stories/synthetic-lead/"]').first().click({ button: 'middle' });
    const tab = await opened; await tab.waitForLoadState('load');
    check('middle click: a new tab, no name left here and no transition there', page.url() === BASE + '/' && (await probe(page)).length === 0 && await page.evaluate(() => [...document.querySelectorAll('*')].every((el) => getComputedStyle(el).viewTransitionName !== 'story-photo')) && (await tab.evaluate(() => [...document.querySelectorAll('*')].every((el) => getComputedStyle(el).viewTransitionName !== 'story-photo'))), JSON.stringify({ url: page.url(), log: await probe(page) }));
    await tab.close();

    // Between two pages seen from the top, the header is simply there: it never moves or fades.
    await page.goto(BASE + '/news/', { waitUntil: 'load' }); await resetProbe(page);
    await page.locator('.site-header .nav a[href="/issues/"]').click();
    r = await revealed(page, '/issues/');
    check('the header is not animated while the page cross-fades', r.ready && r.named.filter((n) => n === 'site-header').length === 1 && r.animations.some((a) => a.includes('(root)')) && !r.animations.some((a) => a.includes('site-header')), JSON.stringify(r));
    await delay(300);

    // No photo, a flyer, and a square thumbnail: cross-fade only.
    for (const [label, from, href] of [['a story without a photo', '/', '/stories/synthetic-nophoto/'], ['a flyer', '/announcements/', '/stories/synthetic-flyer/']]) {
      await page.goto(BASE + from, { waitUntil: 'load' }); await resetProbe(page);
      await page.locator(`main a[href="${href}"]`).first().click();
      r = await revealed(page, href);
      check(`${label}: only the cross-fade`, r.ready && !r.named.includes('story-photo') && r.animations.some((a) => a.includes('(root)')), JSON.stringify(r));
      await delay(300);
    }
    // In a short window the story's photo starts below the fold: nothing flies off the edge.
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.goto(BASE + '/', { waitUntil: 'load' }); await resetProbe(page);
    await page.locator('main a.card[href="/stories/synthetic-lead/"]').first().click();
    r = await revealed(page, '/stories/synthetic-lead/');
    check('a story photo below the fold is not flown to: the card photo fades out in place', r.ready && !r.animations.includes('::view-transition-new(story-photo)') && !r.named.includes('story-photo'), JSON.stringify(r));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE + '/news/', { waitUntil: 'load' }); await resetProbe(page);
    const row = page.locator('.sec-grid a.card.with-photo').first(); const href = await row.getAttribute('href');
    await row.click();
    r = await revealed(page, href);
    check('a square thumbnail into a wide photo keeps to the cross-fade', r.ready && !r.animations.includes('::view-transition-old(story-photo)') || !r.named.includes('story-photo'), JSON.stringify(r));
    await context.close();
  }

  // 6. /admin does not opt in and is not affected.
  {
    const { context, page } = await open();
    await context.addCookies([{ name: '__Host-imc_session', value: token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    await page.goto(BASE + '/admin', { waitUntil: 'load' });
    const admin = await page.evaluate(() => ({ optIn: document.documentElement.outerHTML.includes('@view-transition') || [...document.styleSheets].some((s) => { try { return [...s.cssRules].some((r) => r.cssText.includes('@view-transition')); } catch { return false; } }),
      held: document.querySelectorAll('[data-motion]').length, names: [...document.querySelectorAll('*')].filter((el) => !['none', 'root'].includes(getComputedStyle(el).viewTransitionName)).length }));
    check('/admin carries no view transition opt-in, names or entrances', !admin.optIn && admin.names === 0 && admin.held === 0, JSON.stringify(admin));
    await resetProbe(page); await page.goto(BASE + '/admin/published', { waitUntil: 'load' });
    check('moving inside /admin has no transition', (await probe(page)).every((e) => !e.transition));
    await resetProbe(page); await page.evaluate(() => location.assign('/')); await page.waitForURL(BASE + '/'); await delay(300);
    check('moving from /admin to the site has no transition', (await probe(page)).every((e) => !e.transition), JSON.stringify(await probe(page)));
    const preview = await page.request.post(BASE + '/admin/homepage/preview', { headers: { Origin: BASE }, form: { 'key.0': 'intro', 'visible.0': 'on', version: '0', design: 'classic' } });
    const text = await preview.text();
    check('the administrator preview, which uses the public layout, does not opt in either', preview.status() === 200 && !text.includes('@view-transition') && !text.includes("'story-photo'"), String(preview.status()));
    await context.close();
  }

  // 7. Interaction feedback, and only transform and opacity ever move.
  {
    const { context, page } = await open();
    await page.goto(BASE + '/', { waitUntil: 'load' });
    const style = (locator, prop) => locator.evaluate((el, p) => getComputedStyle(el)[p], prop);
    const lead = page.locator('.hero a.card.lead, .top-stories a.card.lead').first(), img = lead.locator('.media img');
    const origin = await style(img, 'transformOrigin'), scale = await style(img, 'scale');
    await lead.hover(); await delay(1000); // past the entrance of a card that was below the fold
    check('hovering a card zooms its photo in the clipped frame, keeping the saved focus and zoom', (await style(img, 'transform')).startsWith('matrix(1.05') && await style(img, 'transformOrigin') === origin && await style(img, 'scale') === scale && scale === '1.4' && await style(lead.locator('.media'), 'overflow') === 'hidden' && await style(lead, 'boxShadow') === 'none', `${await style(img, 'transform')} ${scale}`);
    const bar = (locator) => locator.evaluate((el) => getComputedStyle(el, '::after').transform);
    const fill = (locator) => locator.evaluate((el) => { const c = getComputedStyle(el, '::before'); return [c.transform, c.backgroundColor, c.transitionDuration]; });
    check('a hovered card draws its bar and stays exactly where it was', await bar(lead) === 'none' && await style(lead, 'transform') === 'none' && await style(lead, 'scale') === 'none' && await style(lead, 'translate') === 'none', await bar(lead));
    check('and its arrow leans 3px without being cut off', await lead.evaluate((card) => { const arrow = card.querySelector('.card-read svg'); return getComputedStyle(arrow).translate === '3px' && arrow.getBoundingClientRect().right <= card.getBoundingClientRect().right; }));
    await page.mouse.down(); await delay(250);
    check('pressing a card dims the photo; nothing else changes and the card does not move', await bar(lead) === 'none' && await style(img, 'opacity') === '0.85' && await style(lead, 'scale') === 'none', `${await bar(lead)} ${await style(img, 'opacity')}`);
    await page.mouse.move(1, 1); await page.mouse.up(); await delay(450);
    await lead.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab'); await delay(450);
    check('keyboard focus zooms the photo and draws the bar too (nothing is hover only)', (await style(img, 'transform')).startsWith('matrix(1.05') && await bar(lead) === 'none');
    const button = page.locator('.header-submit');
    check('a resting button shows no fill', (await fill(button))[0] === 'matrix(0, 0, 0, 1, 0, 0)', String(await fill(button)));
    await button.hover(); await delay(350);
    const hovered = await fill(button);
    check('a hovered button is filled from the left in 200ms and does not move', hovered[0] === 'none' && hovered[2] === '0.2s' && await style(button, 'translate') === 'none' && await style(button, 'transform') === 'none', String(hovered));
    await page.mouse.down(); await delay(30);
    const pressed = await fill(button);
    check('a press is one step deeper at once, with no movement', pressed[0] === 'none' && pressed[1] !== hovered[1] && pressed[2] === '0s' && await style(button, 'scale') === 'none', String(pressed));
    await page.mouse.move(1, 1); await page.mouse.up();
    const bad = [];
    for (const url of PAGES) {
      await page.goto(BASE + url, { waitUntil: 'load' });
      bad.push(...(await page.evaluate(() => {
        const ok = new Set(['transform', 'translate', 'scale', 'opacity']);
        const out = [];
        for (const el of document.querySelectorAll('*')) {
          const s = getComputedStyle(el), properties = s.transitionProperty.split(', '), durations = s.transitionDuration.split(', ');
          properties.forEach((p, i) => { if (parseFloat(durations[i % durations.length]) > 0 && !ok.has(p)) out.push(`${el.className || el.tagName} ${p}`); });
        }
        const walk = (rules) => { for (const r of rules) { if (r instanceof CSSKeyframesRule) for (const f of r.cssRules) for (const p of f.style) { if (!ok.has(p)) out.push(`@keyframes ${r.name} ${p}`); } else if (r.cssRules) walk(r.cssRules); } };
        for (const sheet of document.styleSheets) { try { walk(sheet.cssRules); } catch { /* the blocked font sheet */ } }
        return out;
      })).map((b) => `${url} ${b}`));
    }
    check('no public transition or keyframe touches anything but transform and opacity', !bad.length, [...new Set(bad)].slice(0, 8).join(' | '));
    await page.setViewportSize({ width: 390, height: 844 }); await page.goto(BASE + '/', { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Open menu' }).click();
    check('the phone menu slides in when opened', await page.evaluate(() => document.getAnimations().some((a) => a.animationName === 'motion-open')));
    await delay(500);
    check('and ends fully opaque in place', await page.locator('.mobile-nav-inner').evaluate((el) => getComputedStyle(el).opacity === '1' && getComputedStyle(el).transform === 'none'));
    await context.close();
  }

  // 7b. The rule behind all of the above: hover and press never transform what takes the click.
  const WIDTHS = [390, 640, 1280];
  const EDGE_PAGES = ['/', '/news/', '/stories/synthetic-lead/', '/issues/', '/announcements/', '/search/', '/submit/'];
  {
    const { context, page } = await open();
    const moving = new Set();
    for (const url of EDGE_PAGES) {
      await go(page, BASE + url);
      for (const found of await page.evaluate(() => {
        const out = [];
        const split = (text) => { const parts = []; let depth = 0, from = 0; for (let i = 0; i < text.length; i++) { if (text[i] === '(') depth++; else if (text[i] === ')') depth--; else if (text[i] === ',' && !depth) { parts.push(text.slice(from, i)); from = i + 1; } } parts.push(text.slice(from)); return parts.map((p) => p.trim()); };
        const TARGET = 'a, button, summary, input, select, label, .btn, .card, .featured-link';
        const walk = (rules) => { for (const rule of rules) {
          if (rule.cssRules && !(rule instanceof CSSStyleRule)) walk(rule.cssRules);
          if (!(rule instanceof CSSStyleRule) || !/:(hover|active)/.test(rule.selectorText) || !['transform', 'translate', 'scale', 'rotate'].some((p) => rule.style.getPropertyValue(p))) continue;
          for (const part of split(rule.selectorText)) {
            if (!/:(hover|active)/.test(part) || /::?(before|after)$/.test(part)) continue;
            // Read the selector as if every state applied, then look at what it would move.
            const still = part.replace(/:not\([^()]*\)/g, '').replace(/:(hover|active|focus-visible|focus)(?![-\w])/g, ':defined');
            const hit = [...document.querySelectorAll(still)].filter((el) => el.matches(TARGET) || el.querySelector(TARGET));
            const subject = still.split(/[\s>+~](?![^(]*\))/).pop();
            if (hit.length || /^(a|button|summary|input)(?![-\w])|\.(btn|card|chip|featured-link|viewer-btn|icon-btn)(?![-\w])/.test(subject.replace(/:is\(.*\)/, ''))) out.push(part);
          }
        } };
        for (const sheet of document.styleSheets) { try { walk(sheet.cssRules); } catch { /* the blocked font sheet */ } }
        return out;
      })) moving.add(found);
    }
    check('no public hover or press rule transforms a link, button, field or card (or what holds one)', !moving.size, [...moving].slice(0, 6).join(' | '));
    await context.close();
  }

  // 7c. Geometry and contrast with every state forced on every control (the photo viewer and phone menu open).
  const TYPES = ['/', '/news/', '/news/churches/', '/news/page/2/', '/stories/synthetic-lead/', '/stories/synthetic-nophoto/', '/issues/', '/issues/7/', '/announcements/', '/search/?q=synthetic', '/submit/', '/submit/thanks/', '/confirm/', '/no-such-page/', '/stories/synthetic-lead/#viewer'];
  const CONTROLS = 'a, button, summary, .card';
  const sweep = async (width) => {
    const { context, page } = await open({ viewport: { width, height: 900 } });
    const geometry = new Set(), contrast = new Set();
    let controls = 0, labels = 0;
    for (const url of TYPES) {
      await go(page, BASE + url);
      await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; }' });
      await page.evaluate(() => { dispatchEvent(new Event('beforeprint')); for (const d of document.querySelectorAll('details')) d.open = true; });
      if (url.endsWith('#viewer')) await page.locator('.article a[data-photo]').first().click();
      else if (await page.locator('.menu-toggle').isVisible()) await page.locator('.menu-toggle').click();
      await delay(100);
      const cdp = await context.newCDPSession(page);
      await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
      const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
      const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: CONTROLS });
      const force = (states) => Promise.all(nodeIds.map((nodeId) => cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: states })));
      let rest;
      for (const states of [[], ['hover'], ['hover', 'active'], ['focus', 'focus-visible']]) {
        await force(states);
        const found = await page.evaluate((selector) => {
          const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
          const rgba = (c) => { paint.clearRect(0, 0, 1, 1); paint.fillStyle = c; paint.fillRect(0, 0, 1, 1); return [...paint.getImageData(0, 0, 1, 1).data].map((v, i) => (i === 3 ? v / 255 : v)); };
          const mix = (top, under) => under.map((v, i) => top[i] * top[3] + v * (1 - top[3]));
          const light = (c) => c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
          const ratio = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
          // The box a drawn pseudo-element covers, in the page, after its own transform.
          const drawn = (el, which) => {
            const c = getComputedStyle(el, which);
            if (c.content === 'none' || c.content === 'normal' || c.position !== 'absolute' || c.display === 'none') return null;
            const host = el.getBoundingClientRect(), edge = getComputedStyle(el);
            const m = new DOMMatrix(c.transform === 'none' ? undefined : c.transform), [ox, oy] = c.transformOrigin.split(' ').map(parseFloat);
            const left = host.left + parseFloat(edge.borderLeftWidth) + parseFloat(c.left), top = host.top + parseFloat(edge.borderTopWidth) + parseFloat(c.top);
            return { x: left + ox - ox * m.a + m.e, y: top + oy - oy * m.d + m.f, w: parseFloat(c.width) * m.a, h: parseFloat(c.height) * m.d, colour: c.backgroundColor, image: c.backgroundImage };
          };
          const all = [...document.querySelectorAll(selector)];
          const texts = []; // every visible line of text
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let node; (node = walker.nextNode());) {
            const el = node.parentElement;
            if (!node.textContent.trim() || el.closest('.sr-only, script, style, [hidden]') || getComputedStyle(el).visibility === 'hidden') continue;
            const range = document.createRange(); range.selectNodeContents(node);
            for (const r of range.getClientRects()) if (r.width > 1 && r.height > 1) texts.push({ el, r });
          }
          return all.map((el, i) => {
            const box = el.getBoundingClientRect(), css = getComputedStyle(el);
            if (!box.width || !box.height || css.visibility === 'hidden' || el.closest('[inert], .sr-only, .skip')) return null;
            const name = `${el.tagName}.${el.className} "${el.textContent.trim().slice(0, 24)}"`;
            const out = { i, name, rect: [box.x + scrollX, box.y + scrollY, box.width, box.height].map((v) => Math.round(v * 10) / 10).join(), outside: [], low: [], labels: 0 };
            for (const which of ['::before', '::after']) {
              const d = drawn(el, which);
              if (!d || d.w < 0.5 || d.h < 0.5) continue;
              if (which === '::after' && el.matches('.card, .featured-link')) {
                // The card's bar may sit just outside, but never on text.
                for (const t of texts) if (d.y + d.h > t.r.top + 1 && d.y < t.r.bottom - 1 && d.x + d.w > t.r.left && d.x < t.r.right) { out.outside.push(`bar crosses "${t.el.textContent.trim().slice(0, 20)}"`); break; }
              } else if (d.colour !== 'rgba(0, 0, 0, 0)' && (d.x < box.left - 0.6 || d.y < box.top - 0.6 || d.x + d.w > box.right + 0.6 || d.y + d.h > box.bottom + 0.6)) out.outside.push(`${which} ${Math.round(d.w)}x${Math.round(d.h)} in ${Math.round(box.width)}x${Math.round(box.height)}`);
            }
            // Contrast of every piece of text and icon in the control, over the fill when it is showing.
            const background = (leaf) => {
              let under = [255, 255, 255];
              const chain = []; for (let e = leaf; e; e = e.parentElement) chain.unshift(e);
              for (const e of chain) {
                under = mix(rgba(getComputedStyle(e).backgroundColor), under);
                const f = e === el && drawn(el, '::before');
                if (f && f.w >= box.width * 0.8 && f.h >= box.height * 0.8) under = mix(rgba(f.colour), under);
              }
              return under;
            };
            if (!el.matches('.card, .featured-link')) {
              for (const t of texts.filter((t) => el.contains(t.el))) {
                const under = background(t.el), value = ratio(mix(rgba(getComputedStyle(t.el).color), under), under);
                out.labels++;
                if (value < 4.5 && !el.disabled && el.getAttribute('aria-disabled') !== 'true') out.low.push(`"${t.el.textContent.trim().slice(0, 16)}" ${value.toFixed(2)}`);
              }
              for (const icon of el.querySelectorAll('svg')) {
                if (!icon.getBoundingClientRect().width || icon.closest('.brand')) continue;
                const under = background(icon), value = ratio(mix(rgba(getComputedStyle(icon).color), under), under);
                out.labels++;
                if (value < 3 && !el.disabled && el.getAttribute('aria-disabled') !== 'true') out.low.push(`icon ${value.toFixed(2)}`);
              }
            }
            return out;
          }).filter(Boolean);
        }, CONTROLS);
        if (!states.length) { rest = new Map(found.map((f) => [f.i, f.rect])); controls += found.length; }
        for (const f of found) {
          const where = `${width} ${url} ${states.join('+') || 'rest'} ${f.name}`;
          if (states.length && rest.has(f.i) && rest.get(f.i) !== f.rect) geometry.add(`${where} moved ${rest.get(f.i)} -> ${f.rect}`);
          for (const o of f.outside) geometry.add(`${where} ${o}`);
          for (const low of f.low) contrast.add(`${where} ${low}`);
          labels += f.labels;
        }
      }
      await cdp.detach();
    }
    await context.close();
    return { geometry: [...geometry], contrast: [...contrast], controls, labels };
  };
  const swept = await Promise.all([360, 768, 1280].map(sweep));
  swept.forEach((r, i) => {
    const width = [360, 768, 1280][i];
    check(`${width}px: hover, press and focus move and resize nothing, and every drawing stays in its control (card bars clear the text)`, r.controls > 250 && !r.geometry.length, `${r.controls} controls; ${r.geometry.length}: ${r.geometry.slice(0, 8).join(' | ')}`);
    check(`${width}px: labels keep 4.5:1 and icons 3:1 at rest, hover, press and focus`, r.labels > 800 && !r.contrast.length, `${r.labels} measured; ${r.contrast.length}: ${r.contrast.slice(0, 8).join(' | ')}`);
  });
  {
    const { context, page } = await open({ forcedColors: 'active' });
    await go(page, BASE + '/');
    check('forced colours: no fills over labels, and a card bar in the text colour', await page.locator('.header-submit').evaluate((el) => getComputedStyle(el, '::before').display === 'none') && await page.locator('a.card').first().evaluate((el) => { const probe = document.createElement('i'); probe.style.color = 'CanvasText'; document.body.append(probe); const same = getComputedStyle(el, '::after').backgroundColor === getComputedStyle(probe).color; probe.remove(); return same; }));
    await context.close();
  }

  // 7d. Real presses 1px inside each edge of the main kinds of control, and a run along the bottom edge.
  const KINDS = [['/', '.header-submit'], ['/', '.menu-toggle'], ['/', '.cta .btn'], ['/', 'a.card.lead'], ['/', '.topic-directory > a'], ['/', '.site-footer li a'], ['/', '.spotlight-read'], ['/news/', '.chip'], ['/news/', 'a.card.row'], ['/news/', 'a.pager-num'], ['/stories/synthetic-lead/', '.share button'], ['/stories/synthetic-lead/', '.listen button'], ['/submit/', '.form button[type=submit]'], ['/search/', '.search-form button']];
  const edges = async (width) => {
    const { context, page } = await open({ viewport: { width, height: 900 } });
    const lost = [], flicker = [];
    let presses = 0, at = '';
    for (const [url, kind] of KINDS) {
      if (url !== at) {
        await go(page, BASE + url); at = url;
        await page.evaluate(() => { dispatchEvent(new Event('beforeprint')); document.documentElement.style.scrollBehavior = 'auto'; addEventListener('click', (e) => { window.__clicked = !!window.__aim?.contains(e.target); e.preventDefault(); e.stopImmediatePropagation(); }, true); });
      }
      const target = page.locator(kind).filter({ visible: true }).first();
      if (!await target.count()) continue;
      await page.mouse.move(1, 450);
      const box = await target.evaluate((el) => { el.scrollIntoView({ block: 'center' }); window.__aim = el; window.__enters = 0; el.onmouseenter = () => window.__enters++; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
      for (const [edge, x, y] of [['top', box.x + box.w / 2, box.y + 1], ['bottom', box.x + box.w / 2, box.y + box.h - 1], ['left', box.x + 1, box.y + box.h / 2], ['right', box.x + box.w - 1, box.y + box.h / 2]]) {
        await page.mouse.move(1, 450);
        if (!await page.evaluate(([px, py]) => window.__aim.contains(document.elementFromPoint(px, py)), [x, y])) continue;
        await page.evaluate(() => { window.__clicked = false; });
        await page.mouse.move(x, y); await delay(220); await page.mouse.down(); await delay(160); await page.mouse.up();
        presses++;
        if (!await page.evaluate(() => window.__clicked)) lost.push(`${width} ${kind} ${edge}`);
        await page.evaluate(() => document.activeElement?.blur());
      }
      const y = box.y + box.h - 1, from = box.x + 10, to = box.x + box.w - 10;
      await page.mouse.move(1, 450);
      if (!await page.evaluate(([a, b, py]) => [a, b].every((px) => window.__aim.contains(document.elementFromPoint(px, py))), [from, to, y])) continue;
      await page.evaluate(() => { window.__enters = 0; });
      for (let i = 0; i <= 6; i++) { await page.mouse.move(from + (to - from) * i / 6, y); await delay(i ? 30 : 220); }
      const enters = await page.evaluate(() => window.__enters);
      if (enters !== 1) flicker.push(`${width} ${kind}: ${enters}`);
    }
    await context.close();
    return { lost, flicker, presses };
  };
  const results = await Promise.all([390, 640, 1280].map(edges));
  results.forEach((r, i) => check(`${[390, 640, 1280][i]}px: ${r.presses} real presses just inside the edges all click, and a run along an edge enters once`, r.presses >= 36 && !r.lost.length && !r.flicker.length, `${r.presses}; lost ${r.lost.join(', ')}; flicker ${r.flicker.join(', ')}`));

  // 7e. Presses during a page change: an early one does nothing on the new page; a later one works.
  {
    const early = [], late = [];
    const attempt = async (mode, wait, double = false) => {
      const { context, page } = await open({ viewport: { width: 1280, height: 900 }, hasTouch: mode === 'touch' });
      // When each press really landed after the new page appeared: on a busy machine "early" can arrive late, and a late press may open the link.
      await context.addInitScript(() => { let at = null; addEventListener('pagereveal', (e) => { at = performance.now(); const over = () => { window.__over = true; }; if (e.viewTransition) e.viewTransition.finished.then(over, over); else over(); if (location.pathname === '/issues/') sessionStorage.setItem('test.presses', '[]'); }); addEventListener('pointerdown', () => { if (location.pathname !== '/issues/') return; const all = JSON.parse(sessionStorage.getItem('test.presses') || '[]'); all.push(at === null ? -1 : Math.round(performance.now() - at)); sessionStorage.setItem('test.presses', JSON.stringify(all)); }, true); });
      await context.addInitScript(() => { addEventListener('pagereveal', (e) => { window.__during = !!e.viewTransition; window.__at = performance.now(); if (location.pathname === '/issues/') sessionStorage.setItem('test.during', String(window.__during)); }); addEventListener('click', (e) => { if (location.pathname === '/issues/' && e.target.closest?.('a')) window.__opened = true; }, true); });
      await page.goto(BASE + '/news/', { waitUntil: 'load' });
      const link = page.locator('.section-nav-row .nav a[href="/features/"]'); const box = await link.boundingBox(); const x = box.x + box.width / 2, y = box.y + box.height / 2;
      // Raced: a press that itself navigates can leave the input call unanswered, which must fail, not hang.
      // The pointer is already over the spot before the change starts, so a press costs as few round trips as possible.
      if (mode === 'mouse') await page.mouse.move(x, y);
      const press = () => Promise.race([delay(3000), (async () => { if (mode === 'touch') await page.touchscreen.tap(x, y); else { await page.mouse.down(); await page.mouse.up(); } })().catch(() => {})]);
      await page.evaluate(() => { setTimeout(() => location.assign('/issues/')); });
      await page.waitForURL(BASE + '/issues/', { waitUntil: 'commit' }); await page.waitForFunction(() => window.__during !== undefined, null, { polling: 5 });
      if (wait) await page.waitForFunction((ms) => performance.now() - window.__at >= ms, wait, { polling: 5 });
      // A mouse click made while the change is still running is dropped by the browser (a documented limit), and a busy machine draws it out: wait for its real end.
      if (wait && mode === 'mouse') await page.waitForFunction(() => window.__over, null, { polling: 5 });
      if (mode === 'key') { await link.focus(); await page.keyboard.press('Enter'); } else { await press(); if (double) await press(); }
      if (wait >= 250 || mode === 'key') await page.waitForURL(BASE + '/features/', { timeout: 3000 }).catch(() => {}); else await delay(600);
      const result = { label: `${double ? 'double ' : ''}${mode} at ${wait}ms`, during: await page.evaluate(() => sessionStorage.getItem('test.during') === 'true'), url: page.url().slice(BASE.length), opened: await page.evaluate(() => !!window.__opened), presses: await page.evaluate(() => JSON.parse(sessionStorage.getItem('test.presses') || '[]')) };
      await context.close();
      return result;
    };
    for (const [mode, double] of [['mouse', false], ['touch', false], ['mouse', true], ['touch', true]]) {
      // Only a run whose presses all landed within the 150ms window says anything about early presses. How long a press takes
      // to arrive depends on how busy the machine is, so keep trying until one is early enough (up to 90 seconds each).
      let r = null;
      for (const stop = Date.now() + 90_000; Date.now() < stop && !(r && r.presses.length === (double ? 2 : 1) && r.presses.every((ms) => ms < 150));) r = await attempt(mode, 0, double);
      if (r.presses.length !== (double ? 2 : 1) || r.presses.some((ms) => ms >= 150)) { early.push(`never early enough to judge: ${JSON.stringify(r)}`); continue; }
      if (!r.during || r.url !== '/issues/' || r.opened) early.push(JSON.stringify(r));
    }
    for (const mode of ['mouse', 'touch', 'key']) { const r = await attempt(mode, 250); if (!r.during || r.url !== '/features/') late.push(JSON.stringify(r)); }
    const keyboard = await attempt('key', 0);
    check('a press or double click in the first moments of a page change activates nothing on the new page', !early.length, early.join(' | '));
    check('a click once the change is over works, a tap from 250ms on too, and the keyboard at any time', !late.length && keyboard.url === '/features/', `${late.join(' | ')} ${keyboard.url}`);
    const { context, page } = await open();
    await go(page, BASE + '/news/');
    check('the render-blocking hint only applies where transitions do', /<link rel="expect" href="#main" blocking="render" media="\(prefers-reduced-motion: no-preference\)"/.test(await page.content()));
    await context.close();
  }

  // 8. Layout stays put.
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const { context, page } = await open({ viewport });
    await context.addInitScript(() => { window.__cls = 0; new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) { window.__cls += e.value; window.__shifts = [...(window.__shifts || []), ...e.sources.map((s) => `${s.node?.className || s.node?.nodeName} ${Math.round(s.previousRect.y)}>${Math.round(s.currentRect.y)}`)]; } }).observe({ type: 'layout-shift', buffered: true }); });
    await page.goto(BASE + '/', { waitUntil: 'load' });
    for (let y = 0; y < 8000; y += 400) { await page.evaluate((v) => scrollTo(0, v), y); await delay(50); }
    await delay(800);
    const cls = await page.evaluate(() => window.__cls);
    check(`${viewport.width}px: layout shift stays near zero`, cls < 0.02, `${cls} ${await page.evaluate(() => (window.__shifts || []).join(', '))}`);
    check(`${viewport.width}px: no sideways scrolling`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await context.close();
  }

  check('no uncaught script errors', !errors.length, errors.join(' | '));
  if (failed.length) { console.log(`${failed.length} failed`); process.exitCode = 1; }
  console.log(`${checks} checks passed`);
} catch (e) {
  console.error(e); console.error(logs.join('').slice(-3000)); process.exitCode = 1;
} finally {
  await browser?.close(); server?.kill(); db?.close(); fs.rmSync(scratch, { recursive: true, force: true });
}
