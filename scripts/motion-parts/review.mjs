// What the review of issue #283 found, each as a reader or an editor meets it: presses and selections while something
// arrives, headlines of every shape, real touch swipes, crops and flyers, languages, votes after a reset, limits, kept
// parts, and every color theme and style set. Written so that it also runs against an older build (from its own folder).
import fs from 'node:fs';
import { check, start, stop, get, post, delay, db, sessions, signIn, BASE, PORT, ROOT, closeData } from '../motion-parts-fixture.mjs';
import { all, saveParts, partFields, KEYS, site, version, layoutForm, shas } from './common.mjs';
import { save, set } from './motion.mjs';
import { STYLE_SETS } from '../../src/lib/site-design.ts';

const run = (sql, ...v) => db.prepare(sql).run(...v);
const flush = () => db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
const storyId = (slug) => Number(db.prepare('SELECT id FROM stories WHERE slug=?').get(slug).id);
const section = (html, key) => new RegExp(`<section[^>]*id="${key}"[\\s\\S]*?</section>`).exec(html)?.[0] ?? '';
const homeHtml = async () => (await get('/')).text;
const part = async (key) => section(await homeHtml(), key);
const audits = (action) => db.prepare('SELECT detail FROM audit_log WHERE action=? ORDER BY id').all(action).map((r) => JSON.parse(r.detail || '{}'));
const stored = () => JSON.parse(db.prepare('SELECT blocks FROM homepage_layout').get().blocks);
const allVotes = () => db.prepare('SELECT part_key, SUM(votes) AS n FROM poll_votes GROUP BY part_key').all().map((r) => `${r.part_key}:${r.n}`).join();
const pollId = (html) => /data-ip-poll="([0-9a-f]{16})"/.exec(html)?.[1];

async function visit(browser, url = '/', opts = {}) {
  const context = await browser.newContext({ viewport: { width: opts.width ?? 1280, height: opts.height ?? 800 }, reducedMotion: opts.reduce ? 'reduce' : 'no-preference', hasTouch: !!opts.touch, isMobile: !!opts.touch });
  if (opts.init) await context.addInitScript(opts.init);
  const page = await context.newPage();
  await page.goto(BASE + url, { waitUntil: opts.until ?? 'load' });
  return { context, page };
}

export default async function review(browser) {
  let server = await site(browser, 'review');
  check('review: the parts are saved', (await saveParts()).status === 200);
  // STEPS=swipes,resets runs only those. With KEEP_GOING a step that stops is one failed check, and the next one runs.
  for (const step of [presses, headlines, swipes, steadyButtons, setUp, photos, languages, resets, editor, map, looks]) {
    if (process.env.STEPS && !process.env.STEPS.split(',').includes(step.name)) continue;
    try { await step(browser); } catch (e) { if (!process.env.KEEP_GOING) throw e; check(`${step.name} runs to its end`, false, String(e).slice(0, 200)); }
  }
  await stop(server);
  closeData();
  if (process.env.STEPS && !process.env.STEPS.split(',').includes('limits')) return;
  process.env.TRUST_PROXY = 'true'; // so this test can speak for many connections
  try { server = await site(browser, 'limits'); await saveParts(); await limits(); await stop(server); } finally { delete process.env.TRUST_PROXY; }
}

/* ---- M1, M7: a press or a selection while something arrives ---- */
async function presses(browser) {
  await save(set('lively'));
  const aim = () => { const words = [...document.querySelectorAll('main a .mo-word')]; const last = words.at(-1); if (!last) return null; const r = last.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  for (const hold of [150, 2300]) {
    const { context, page } = await visit(browser, '/', { until: 'commit' });
    await page.waitForFunction(() => document.querySelector('main a .mo-word'), null, { polling: 5 });
    const at = await page.evaluate(aim);
    // The short press starts just before the effect ends, so its end falls inside the press.
    if (hold < 1000) await page.waitForFunction(() => { const a = document.getAnimations().filter((x) => x.animationName === 'mo-word').at(-1); return !a || a.effect.getComputedTiming().endTime - a.currentTime < 60; }, null, { polling: 5 });
    await page.mouse.move(...at); await page.mouse.down(); await delay(hold); await page.mouse.up(); await delay(900);
    check(`press: a headline link pressed for ${hold} ms while its words arrive opens the story`, new URL(page.url()).pathname.startsWith('/stories/'), page.url());
    await context.close();
  }
  {
    const { context, page } = await visit(browser, '/stories/sample-story/', { until: 'commit' });
    await page.waitForFunction(() => document.querySelectorAll('.mo-word').length > 3, null, { polling: 5 });
    const [a, b] = await page.evaluate(() => { const w = [...document.querySelectorAll('.mo-word')].slice(0, 3).map((x) => x.getBoundingClientRect()); return [[w[0].x + 2, w[0].y + w[0].height / 2], [w[2].right - 2, w[2].y + w[2].height / 2]]; });
    await page.mouse.move(...a); await page.mouse.down(); await page.mouse.move(...b, { steps: 6 }); await page.mouse.up();
    const chosen = await page.evaluate(() => getSelection().toString().trim());
    await delay(2600);
    const later = await page.evaluate(() => getSelection().toString().trim());
    check('press: words of a headline selected while they arrive stay selected', chosen.split(/\s+/).length >= 3 && later === chosen, `"${chosen}" then "${later}"`);
    await page.evaluate(() => getSelection().removeAllRanges()); await delay(900);
    check('press: once nothing is selected the headline is plain text again', await page.evaluate(() => !document.querySelector('.mo-word') && document.querySelector('main h1').textContent.trim() === 'Sample church members paint the fellowship hall together'));
    await context.close();
  }
  // A block that is arriving: pressed near the edge of a link in it, the link must still be there at the release.
  for (const [name, design] of [['today’s movement', {}], ['lively', set('lively')], ['cinematic', set('cinematic')], ['slide', { moEnter: 'slide' }]]) {
    await save(design);
    const lost = [], moved = []; let pressed = 0;
    for (const wait of [60, 200, 350]) for (const sel of ['.cta a', `#${KEYS.poll} button[type=submit]`, '.topic-directory a']) {
      const { context, page } = await visit(browser);
      await delay(400);
      await page.evaluate((s) => {
        const el = [...document.querySelectorAll(s)].at(-1); window.aimed = el; window.clicks = 0;
        window.landed = false;
        addEventListener('pointerdown', (e) => { window.landed = el.contains(e.target); }, true);
        addEventListener('click', (e) => { e.preventDefault(); if (el.contains(e.target)) window.clicks++; }, true);
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
      }, sel);
      await delay(wait);
      const box = () => page.evaluate(() => { const r = window.aimed.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
      const [x, y, w, h] = await box();
      if (name === 'slide') await page.mouse.move(x + 10, y + h / 2); else await page.mouse.move(x + w / 2, y + h * 0.75);
      await page.mouse.down();
      const down = await box(); await delay(100); const up = await box();
      await page.mouse.up(); await delay(60);
      pressed++;
      if (Math.abs(down[1] - up[1]) > 0.5 || Math.abs(down[0] - up[0]) > 0.5) moved.push(`${sel} at ${wait}: ${down.slice(0, 2)} > ${up.slice(0, 2)}`);
      if (!(await page.evaluate(() => window.landed))) lost.push(`${sel} at ${wait} ms: the test missed it`);
      else if (!(await page.evaluate(() => window.clicks))) lost.push(`${sel} at ${wait} ms`);
      await delay(1300);
      if (await page.evaluate(() => document.getAnimations().some((a) => a.effect?.target?.contains(window.aimed) && a.effect.target.matches('[data-motion]')))) lost.push(`${sel} at ${wait} ms never came to rest`);
      await context.close();
    }
    check(`arriving, ${name}: every press on a link or button counts and the block holds still under it`, !lost.length && !moved.length && pressed === 9, [...lost, ...moved].join(' | '));
  }
  // Pressed, dragged off and let go without a click: the block goes on, however long the mouse keeps moving.
  for (const [name, design] of [['today’s movement', {}], ['lively', set('lively')]]) {
    await save(design);
    const { context, page } = await visit(browser);
    await delay(400);
    await page.evaluate(() => document.querySelector('.cta a').scrollIntoView({ block: 'center', behavior: 'instant' }));
    await delay(80);
    const held = () => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'paused' && a.effect?.target?.contains(document.querySelector('.cta a')) && a.effect.target.matches('[data-motion]')).length);
    const r = await page.evaluate(() => { const b = document.querySelector('.cta a').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height * 0.75]; });
    await page.mouse.move(...r); await page.mouse.down(); await delay(60);
    const during = await held();
    await page.mouse.move(r[0], r[1] + 150, { steps: 3 }); await page.mouse.up();
    for (let i = 0; i < 25; i++) { await page.mouse.move(r[0] + (i % 2) * 6, r[1] + 150); await delay(40); }
    const after = await held();
    check(`arriving, ${name}: a press let go elsewhere holds the block only a moment, even while the mouse keeps moving`, during === 1 && after === 0, `held while pressed ${during}, a second after ${after}`);
    await context.close();
  }
  // Keyboard focus still ends an entrance at once.
  for (const [name, design] of [['today’s movement', {}], ['lively', set('lively')]]) {
    await save(design);
    const { context, page } = await visit(browser);
    await delay(400);
    await page.evaluate(() => { const all = [...document.querySelectorAll('main :is(a, button, input, summary)')], el = document.querySelector('.cta a'); for (let i = all.indexOf(el) - 1; i >= 0; i--) { all[i].focus({ preventScroll: true }); if (document.activeElement === all[i]) break; } });
    await page.keyboard.press('Tab'); await delay(60);
    check(`arriving, ${name}: a link reached with Tab is in place at once`, await page.evaluate(() => document.activeElement.matches('.cta a') && !document.getAnimations().some((a) => a.effect?.target?.contains(document.activeElement) && ['running', 'paused'].includes(a.playState) && a.effect.target.closest('main') && a.effect.target.matches('[data-motion]'))));
    await context.close();
  }
  // Gentle: what is already well on screen is never dimmed (L1).
  await save(set('gentle'));
  {
    const { context, page } = await visit(browser);
    await delay(400);
    const dim = await page.evaluate(async () => {
      const el = document.querySelector('.topic-directory');
      el.scrollIntoView({ block: 'start', behavior: 'instant' });
      const seen = [];
      for (let i = 0; i < 30; i++) { await new Promise((r) => requestAnimationFrame(r)); for (const x of document.querySelectorAll('main *')) { const r = x.getBoundingClientRect(); if (r.height && r.top > 0 && r.top < innerHeight - 250 && Number(getComputedStyle(x).opacity) < 0.97 && !x.closest('.photos-carousel-mark, .reading-progress')) seen.push(`${x.tagName}.${x.className} ${getComputedStyle(x).opacity}`); } }
      return [...new Set(seen)].slice(0, 4);
    });
    check('gentle: nothing already well on screen goes faint', !dim.length, dim.join(' | '));
    await context.close();
  }
}

/* ---- M2: headlines of every shape keep their lines ---- */
async function headlines(browser) {
  await save(set('lively'));
  const id = storyId('sample-camp'), was = db.prepare('SELECT title FROM stories WHERE id=?').get(id).title, faults = [];
  const grow = () => { const s = () => { if (document.documentElement) document.documentElement.style.fontSize = '200%'; }; s(); document.addEventListener('readystatechange', s); };
  const watch = () => {
    window.seen = [];
    const look = () => {
      const h = document.querySelector('main h1');
      if (h && document.readyState !== 'loading') {
        const words = document.querySelectorAll('.mo-word').length; let plain = 0;
        // The same words as plain text, in the same frame and font: what the headline measures without the effect.
        if (words) { const copy = h.cloneNode(false); copy.textContent = h.textContent; h.after(copy); plain = Math.round(copy.getBoundingClientRect().height); copy.remove(); }
        window.seen.push([Math.round(h.getBoundingClientRect().height), document.documentElement.scrollWidth - document.documentElement.clientWidth, words, plain]);
      }
      if (window.seen.length < 400) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  };
  let worded = 0, cjk = 0;
  for (const [title, big] of [
    ['Sample church members paint the fellowship hall together'],
    ['Sample Spanish-speaking church holds a hands-on back-to-school day'],
    ['示例教会成员一起粉刷团契大厅 并为社区居民准备晚餐和音乐活动'],
    ['Sample $1,200/week mother-daughter–led after-school program/clinic opens'],
    [`Sample ${'intergenerational'.repeat(3).slice(0, 50)} word`],
    ['Sample intergenerational congregations rejoice', true],
    ['Sample church members paint the fellowship hall together', true],
  ]) {
    run('UPDATE stories SET title=?, rev=rev+1 WHERE id=?', title, id); flush();
    await save({}); await save(set('lively')); // a save clears the page cache
    for (const width of [360, 390, 768, 1280]) {
      const { context, page } = await visit(browser, '/stories/sample-camp/', { width, init: big ? `(${grow})();(${watch})()` : `(${watch})()` });
      await page.evaluate(() => document.fonts.ready); await delay(2600);
      const seen = await page.evaluate(() => window.seen), last = seen.at(-1);
      const words = seen.filter((s) => s[2] > 0), still = await page.evaluate(() => { const h = document.querySelector('main h1'), copy = h.cloneNode(true); h.after(copy); const same = copy.getBoundingClientRect().height; copy.remove(); return Math.round(same); });
      if (words.length) worded++; else if (/[\u4e00-\u9fff]/.test(title)) cjk++;
      const off = words.find((s) => Math.abs(s[0] - s[3]) > 1);
      if (off) faults.push(`${big ? '200% ' : ''}"${title.slice(0, 24)}" ${width}: ${off[0]}px tall, ${off[3]}px without the effect`);
      if (Math.max(...seen.map((s) => s[1])) > Math.max(0, last[1])) faults.push(`${big ? '200% ' : ''}"${title.slice(0, 24)}" ${width}: ${Math.max(...seen.map((s) => s[1]))}px too wide`);
      if (last[2] || Math.abs(still - last[0]) > 1) faults.push(`"${title.slice(0, 24)}" ${width}: not put back`);
      await context.close();
    }
  }
  run('UPDATE stories SET title=?, rev=rev+1 WHERE id=?', was, id); flush();
  check('headlines: hyphens, slashes, Chinese, a 50-letter word and 200% text never change height or stick out while the words arrive', !faults.length && worded >= 20, `${worded} ${faults.join(' | ')}`);
  check('headlines: a language without spaces is not taken apart', cjk === 4, String(cjk));
  await save({});
}

/* ---- M3: the magazine by real touch ---- */
async function swipes(browser) {
  for (const width of [390, 820]) {
    const { context, page } = await visit(browser, '/', { width, height: 850, touch: true });
    const cdp = await context.newCDPSession(page);
    await page.evaluate((k) => document.getElementById(k).scrollIntoView({ block: 'center', behavior: 'instant' }), KEYS.flipbook);
    await page.locator(`#${KEYS.flipbook} .is-book`).waitFor({ state: 'attached' });
    await page.evaluate((k) => document.querySelector(`#${k} .is-book`).scrollIntoView({ block: 'center', behavior: 'instant' }), KEYS.flipbook);
    await delay(900);
    const where = async () => (await page.locator(`#${KEYS.flipbook} .ip-count`).textContent()).trim();
    const drag = async (dx, dy) => {
      const [x, y] = await page.evaluate((k) => { const r = document.querySelector(`#${k} .ip-page:not(.ip-off)`).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, KEYS.flipbook);
      const from = [x - dx / 2, y - dy / 2];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from[0], y: from[1] }] });
      for (let i = 1; i <= 12; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from[0] + (dx * i) / 12, y: from[1] + (dy * i) / 12 }] }); await delay(16); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await delay(600);
    };
    const opened = await where();
    await drag(-200, 6); const second = await where();
    await drag(-200, -6); const third = await where();
    await drag(200, 6); const back = await where();
    check(`touch ${width}: swiping left turns the page, swiping right turns it back`, opened === 'Cover' && second !== opened && third !== second && back === second, [opened, second, third, back].join(' > '));
    const y = await page.evaluate(() => scrollY);
    await drag(4, -220);
    check(`touch ${width}: a finger moving up scrolls the page and turns nothing`, await where() === back && (await page.evaluate(() => scrollY)) > y + 80, `${await where()} ${y} > ${await page.evaluate(() => scrollY)}`);
    await context.close();
  }
}

/* The page buttons stay under the pointer from the cover to the last page. */
async function steadyButtons(browser) {
  for (const width of [720, 768, 1024, 1280]) {
    const { context, page } = await visit(browser, '/', { width, height: 1000, reduce: true });
    const book = page.locator(`#${KEYS.flipbook}`), next = book.getByRole('button', { name: 'Turn page' });
    await next.scrollIntoViewIfNeeded();
    const top = () => next.evaluate((b) => Math.round(b.getBoundingClientRect().top + scrollY));
    const seen = [await top()];
    while (seen.length < 40 && await next.evaluate((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true')) { await next.click(); await delay(60); seen.push(await top()); }
    check(`magazine, ${width}: the buttons stay in place on every page`, seen.length > 3 && Math.max(...seen) - Math.min(...seen) <= 1, seen.join(' '));
    await context.close();
  }
}

/* ---- L7: nothing jumps later ---- */
async function setUp(browser) {
  for (const width of [390, 1280]) {
    const { context, page } = await visit(browser, '/', { width, reduce: true });
    await page.evaluate(() => document.fonts.ready); await delay(300);
    const tops = () => page.evaluate(() => [...document.querySelectorAll('.ip')].map((e) => `${e.id} ${Math.round(e.getBoundingClientRect().top + scrollY)} ${e.offsetHeight}`).join());
    const before = await tops();
    for (let y = 0; y < 12000; y += 500) { await page.evaluate((v) => scrollTo(0, v), y); await delay(25); }
    await delay(300);
    check(`set up ${width}: every part has its size before a reader reaches it`, before === await tops() && before.split(',').length === 7, `${before}\n     ${await tops()}`);
    await context.close();
  }
}

/* ---- M4: crops and flyers as on the cards ---- */
async function photos() {
  const crop = storyId('sample-supper'), flyer = storyId('sample-schools');
  run('UPDATE story_photos SET focal_x=20, focal_y=80, zoom=1.6 WHERE story_id=?', crop);
  run('UPDATE stories SET announcement=?, rev=rev+1 WHERE id=?', JSON.stringify({ kind: 'announcement' }), flyer);
  run('UPDATE stories SET featured=1, rev=rev+1 WHERE slug IN (?,?,?,?)', 'sample-news-4', 'sample-news-5', 'sample-news-6', 'sample-news-7'); // they fill the top of the page
  flush(); await saveParts();
  const html = await homeHtml();
  for (const [name, key] of [['slider', KEYS.slider], ['magazine', KEYS.flipbook]]) {
    const own = section(html, key), photoOf = (slug) => new RegExp(`<span class="ip-shot"([^>]*)><img[^>]*src="/media/stories/${slug}/[^>]*>`).exec(own) ?? [];
    const plain = photoOf('sample-kids')[0] ? photoOf('sample-kids') : photoOf('sample-camp'), // whichever of the two this part shows
      cropped = photoOf('sample-supper'), whole = photoOf('sample-schools');
    check(`photos, ${name}: a saved crop is used`, /20% 80%/.test(cropped[0] ?? '') && /1\.6/.test(cropped[0] ?? '') && !/20% 80%/.test(plain[0] ?? ''), cropped[0]);
    check(`photos, ${name}: a flyer is shown whole, an ordinary photo is not`, /data-fit="contain"/.test(whole[1] ?? '') && !!plain[0] && !/data-fit/.test(plain[1] ?? ''), whole[0]);
  }
  run('UPDATE stories SET announcement=NULL, rev=rev+1 WHERE id=?', flyer);
  run('UPDATE stories SET featured=0, rev=rev+1 WHERE slug LIKE ?', 'sample-news-%');
  flush(); await saveParts();
}

/* ---- M5, L9, L3: what the parts hold ---- */
async function languages() {
  run("INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1", JSON.stringify({ on: ['languages'] }));
  const id = storyId('sample-camp'), row = { ...db.prepare('SELECT * FROM stories WHERE id=?').get(id) }, photo = { ...db.prepare('SELECT * FROM story_photos WHERE story_id=?').get(id) };
  const insert = (table, r) => { const k = Object.keys(r); return Number(run(`INSERT INTO ${table}(${k.join()}) VALUES(${k.map(() => '?').join()})`, ...Object.values(r)).lastInsertRowid); };
  run("UPDATE stories SET translation_set='sample-set', language='en', rev=rev+1 WHERE id=?", id);
  delete row.id; delete photo.id;
  const other = insert('stories', { ...row, slug: 'muestra-ninos', title: 'Niños de muestra plantan bulbos', language: 'es', translation_set: 'sample-set' });
  insert('story_photos', { ...photo, story_id: other });
  flush(); await delay(1200); await saveParts();
  const html = await homeHtml(), slider = section(html, KEYS.slider), map = section(html, KEYS.map);
  const both = (await get('/stories/muestra-ninos/')).status === 200;
  const count = (s, slug) => s.split(`href="/stories/${slug}/"`).length - 1;
  check('languages: the slider shows a story once, not once in each language', both && count(slider, 'sample-camp') + count(slider, 'muestra-ninos') === 1, `${count(slider, 'sample-camp')} ${count(slider, 'muestra-ninos')}`);
  check('languages: the map counts it once in its place', count(map, 'sample-camp') + count(map, 'muestra-ninos') <= 1 && [...map.matchAll(/<h3>[^<]*<span>\((\d+)\)/g)].reduce((n, m) => n + Number(m[1]), 0) === 15, [...map.matchAll(/<h3>[^<]*<span>\((\d+)\)/g)].map((m) => m[1]).join());
  run('DELETE FROM story_photos WHERE story_id=?', other); run('DELETE FROM stories WHERE id=?', other);
  run("UPDATE stories SET translation_set='', rev=rev+1 WHERE id=?", id); flush();

  // L9: what the top of the page shows is not repeated while enough others remain.
  await saveParts();
  let home = await homeHtml();
  const slides = (s) => [...section(s, KEYS.slider).matchAll(/href="\/stories\/([^/]+)\/"/g)].map((m) => m[1]), above = (s) => [...s.slice(0, s.indexOf('data-ip="slider"')).matchAll(/class="card (?:lead|side)[^>]*href="\/stories\/([^/]+)\/"/g)].map((m) => m[1]);
  const top = ['sample-panel', 'sample-story', 'sample-supper', 'sample-kids', 'sample-youth'];
  check('slider: stories of the featured panel and the top stories are not shown again', slides(home).length === 10 && !slides(home).some((s) => top.includes(s)), slides(home).join());
  run("UPDATE stories SET status='unpublished', rev=rev+1 WHERE slug LIKE 'sample-news-%' OR slug='sample-camp'"); flush(); await saveParts();
  home = await homeHtml();
  check('slider: with few stories it shows them all rather than nearly nothing', slides(home).length === 6 && slides(home).includes('sample-panel'), slides(home).join());
  run("UPDATE stories SET status='live', rev=rev+1 WHERE status='unpublished'"); flush();

  // L3: an album whose photos are all gone from the library.
  const [a, b] = shas(), album = { heading: 'A sample album', 'sha.0': a, 'alt.0': 'A made-up album photo.', 'sha.1': b, 'alt.1': 'Another made-up album photo.' };
  await saveParts([['flipbook', album]]);
  const shown = await part(KEYS.flipbook);
  for (const s of [a, b]) run('INSERT INTO library_photos(sha256, hidden, uploaded, created_at, updated_at) VALUES(?,1,0,1,1) ON CONFLICT(sha256) DO UPDATE SET hidden=1', s);
  flush(); await save({}, 'admin', { theme: 'cedar' }); await save({});
  check('album: with every photo hidden it is left out, never turned into the issue', shown.includes('A made-up album photo.') && !(await homeHtml()).includes(`id="${KEYS.flipbook}"`), (await part(KEYS.flipbook)).slice(0, 300));
  run('UPDATE library_photos SET hidden=0'); flush(); await saveParts();
}

/* ---- M6, L5, L8: votes, resets, removed polls ---- */
async function resets(browser) {
  const { context, page } = await visit(browser);
  const ask = async () => { await page.locator(`#${KEYS.poll}`).getByLabel('Music in worship').check(); await page.locator(`#${KEYS.poll}`).getByRole('button', { name: 'Vote' }).click(); await page.locator(`#${KEYS.poll} .ip-results`).waitFor(); };
  await ask(); await page.reload();
  await page.locator(`#${KEYS.poll}`).scrollIntoViewIfNeeded();
  await page.locator(`#${KEYS.poll} .ip-results`).waitFor();
  const kept = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
  const form = await layoutForm(all()), at = Object.keys(form).find((k) => form[k] === 'poll' && k.endsWith('.type')).split('.')[1];
  let r = await post('/admin/homepage', { ...form, version: String(Number(form.version) - 1), action: `poll-reset-yes:${at}` }, 'admin');
  check('reset: refused when the layout was saved since the page was opened', r.status === 409 && allVotes() === `${KEYS.poll}:1`, `${r.status} ${allVotes()}`);
  r = await post('/admin/homepage', { ...form, action: `poll-reset-yes:${at}` }, 'admin');
  check('reset: the votes are zero', r.status === 200 && allVotes() === '');
  await page.reload(); await page.locator(`#${KEYS.poll}`).scrollIntoViewIfNeeded(); await delay(900);
  const again = await page.locator(`#${KEYS.poll} form`).count();
  check('reset: a browser that voted before is asked again', again === 1, kept);
  if (again) await ask(); else await fetch(`${BASE}/api/poll`, { method: 'POST', headers: { origin: BASE, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ part: KEYS.poll, poll: pollId(await homeHtml()), choice: '1' }) });
  await page.reload(); await page.locator(`#${KEYS.poll}`).scrollIntoViewIfNeeded(); await page.locator(`#${KEYS.poll} .ip-results`).waitFor();
  check('reset: its new vote counts and is remembered', allVotes() === `${KEYS.poll}:1`);
  check('reset: nothing in the browser says who voted or for what', /^\[\["imc\.poll\.part-poll\.[0-9a-f]{16}","\d+"\]\]$/.test(kept), kept);
  check('poll: no promise is made that totals are secret', !/to see the results/.test(await homeHtml()) && (await homeHtml()).includes('Vote, then see the results.'));
  await context.close();

  // A hidden poll still shows its totals and can be reset; a removed one takes its votes with it, said before the save.
  const hidden = { ...form, version: await version() }; delete hidden[`visible.${at}`];
  r = await post('/admin/homepage', hidden, 'admin');
  check('editor: a hidden poll still shows its totals and its reset', r.status === 200 && r.text.includes('Votes so far: 1') && r.text.includes(`poll-reset:${at}`));
  r = await post('/admin/homepage', { ...hidden, version: await version(), action: `poll-reset-yes:${at}` }, 'admin');
  check('editor: and is reset like a shown one', r.status === 200 && allVotes() === '', allVotes());
  await saveParts();
  await fetch(`${BASE}/api/poll`, { method: 'POST', headers: { origin: BASE, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ part: KEYS.poll, poll: pollId(await homeHtml()), choice: '1' }) });
  r = await post('/admin/homepage', await layoutForm(all(), 'admin', { action: `remove:${at}` }), 'admin');
  check('removed poll: before the save the editor says the votes go, and none are gone yet', r.status === 200 && r.text.includes('Saving will also delete the one vote of') && r.text.includes('Have your say') && allVotes() === `${KEYS.poll}:1`, `${r.status} ${allVotes()}`);
  await saveParts(all().filter(([t]) => t !== 'poll'));
  const entry = audits('homepage.update').at(-1);
  check('removed poll: the save deletes them, and the audit entry has the number only', allVotes() === '' && !db.prepare('SELECT 1 FROM poll_resets').get() && entry.pollVotesRemoved === 1 && !/say|topic|worship/i.test(JSON.stringify(entry)), `${allVotes()} ${JSON.stringify(entry)}`);
  await saveParts();
}

/* ---- the editor: Enter, guard, reasons, places, kept parts ---- */
async function editor(browser) {
  // L4: taking “Before” off.
  const compare = { heading: 'See the change', ...Object.fromEntries(Object.entries(partFields().compare).filter(([k]) => k !== 'heading')) }, after = compare['alt.1'];
  let form = await layoutForm([['compare', compare]]);
  const at = Object.keys(form).find((k) => form[k] === 'compare' && k.endsWith('.type')).split('.')[1];
  let r = await post('/admin/homepage', { ...form, action: `unpick:${at}:0` }, 'admin');
  const value = (text, name) => new RegExp(`name="p\\.${at}\\.${name.replace('.', '\\.')}"[^>]*value="([^"]*)"|<textarea[^>]*name="p\\.${at}\\.${name.replace('.', '\\.')}"[^>]*>([^<]*)`).exec(text)?.slice(1).find((v) => v !== undefined);
  check('comparison: with “Before” taken off, “After” is still “After”', r.status === 200 && !value(r.text, 'sha.0') && value(r.text, 'sha.1') === compare['sha.1'] && value(r.text, 'alt.1') === after, `${value(r.text, 'sha.0')} ${value(r.text, 'sha.1')}`);
  await saveParts([['compare', { heading: 'See the change', 'sha.0': '', 'alt.0': '', 'sha.1': compare['sha.1'], 'alt.1': after }]]);
  const kept = stored().find((b) => b.key === KEYS.compare)?.part.photos;
  check('comparison: saved so, the empty place is kept and the part is not shown', kept?.length === 2 && kept[0].sha === '' && kept[1].sha === compare['sha.1'] && !(await homeHtml()).includes(`id="${KEYS.compare}"`), JSON.stringify(kept));
  r = await get('/admin/homepage', 'admin');
  check('comparison: opened again, the empty place is still first', !value(r.text, 'sha.0') && value(r.text, 'sha.1') === compare['sha.1']);

  // Unknown fields of a later release survive a save, in rows too.
  await saveParts();
  const blocks = stored();
  const poll = blocks.find((b) => b.key === KEYS.poll).part, quiz = blocks.find((b) => b.key === KEYS.quiz).part, time = blocks.find((b) => b.key === KEYS.timeline).part, map = blocks.find((b) => b.key === KEYS.map).part;
  poll.later = 'kept-poll'; quiz.quiz[0].later = 'kept-quiz'; time.entries[1].later = 'kept-entry'; map.mapBy = 'county';
  run('UPDATE homepage_layout SET blocks=?', JSON.stringify(blocks)); flush();
  await saveParts(all().map(([t, f]) => [t, t === 'timeline' ? { ...f, heading: 'Our longer story' } : f]));
  const text = JSON.stringify(stored());
  check('later release: unknown fields of the parts and their rows, and an unknown map choice, survive a save', ['kept-poll', 'kept-quiz', 'kept-entry', '"mapBy":"county"', 'Our longer story'].every((w) => text.includes(w)), text.slice(0, 200));
  await saveParts(all().map(([t, f]) => [t, t === 'map' ? { ...f, mapBy: 'group' } : f]));
  check('later release: choosing another way for the map replaces it', stored().find((b) => b.key === KEYS.map).part.mapBy === 'group');
  await saveParts();

  // A refused part says why, in the part itself.
  r = await saveParts([['quiz', { 'qq.0': 'A sample question?', 'qa.0': 'Yes\nNo', 'qr.0': '' }], ['poll', partFields().poll]]);
  const details = new RegExp(`id="block-${KEYS.quiz}"[\\s\\S]*?id="block-${KEYS.poll}"`).exec(r.text)?.[0] ?? '';
  check('refused: the reason stands in the part it is about', r.status === 400 && /role="alert"|admin-error|pf-problem/.test(details) && /right one/.test(details), details.slice(0, 300));

  // In the browser: Enter saves nothing, leaving warns.
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
    await signIn(context, 'admin');
    const page = await context.newPage(), before = JSON.stringify(stored());
    await page.goto(`${BASE}/admin/homepage`);
    for (const [key, name] of [[KEYS.poll, 'question'], [KEYS.quiz, 'qq.0'], [KEYS.timeline, 'title.0']]) {
      await page.evaluate((k) => { for (const d of document.querySelectorAll(`#block-${k} details, #part-${k}`)) d.open = true; }, key);
      const field = page.locator(`#block-${key} [name$=".${name}"]`);
      await field.fill('Typed but not saved'); 
      if (await field.evaluate((f) => f.tagName === 'INPUT')) { await field.press('Enter'); await page.waitForLoadState(); await delay(150); }
      check(`Enter in ${name}: nothing is saved and the words stay`, JSON.stringify(stored()) === before && await page.locator(`#block-${key} [name$=".${name}"]`).inputValue() === 'Typed but not saved');
    }
    let warned = false; page.on('dialog', (d) => { warned ||= d.type() === 'beforeunload'; void d.accept(); });
    await page.locator(`[name$=".question"]`).first().evaluate((f) => { f.closest('details').open = true; });
    await page.locator(`[name$=".question"]`).first().fill('Typed and about to be lost'); await page.goto(`${BASE}/admin`).catch(() => {});
    check('leaving with unsaved words in a part warns', warned);
    await context.close();
  }

  // Parts kept from a later release but not shown: said, kept by a save, removed only by Restore default layout and a save.
  const many = stored(), cta = many.findIndex((b) => b.key === 'cta');
  many.splice(cta, 0, ...Array.from({ length: 14 }, (_, i) => ({ key: `part-extra${i}`, visible: true, part: { type: 'quote', heading: `Extra ${i}`, text: 'Made-up words.' } })), { key: 'part-future', visible: true, part: { type: 'hologram', words: 'Later' } });
  run('UPDATE homepage_layout SET blocks=?', JSON.stringify(many)); flush();
  const total = many.filter((b) => b.part).length, hidden = total - 12;
  r = await get('/admin/homepage', 'admin');
  check(`kept parts: the editor says ${hidden} are saved but not shown`, r.text.includes(`${hidden} parts from a newer version of this site are saved but not shown`), /homepage-kept[\s\S]{0,300}/.exec(r.text)?.[0]);
  if (process.env.SHOTS) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } }); await signIn(context, 'admin'); const page = await context.newPage(); await page.goto(`${BASE}/admin/homepage`);
    await page.locator('.homepage-parts').screenshot({ path: `${process.env.SHOTS}/editor-kept-1280.png` }); await context.close();
  }
  const out = (html, extra = {}) => {
    const o = { version: /name="version" value="(\d+)"/.exec(html)[1], page_user: String(sessions.admin.id), design: 'classic', action: 'save', ...extra };
    for (const m of html.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) { const n = /name="([^"]+)"/.exec(m[0])?.[1], v = /value="([^"]*)"/.exec(m[0])?.[1] ?? ''; if (n && !(n in o) && /^(key\.|drop_kept|p\.\d+\.(type|sha))/.test(n)) o[n] = v; }
    for (const m of html.matchAll(/name="(visible\.\d+)"[^>]*checked/g)) o[m[1]] = 'on';
    for (const m of html.matchAll(/name="section\.(\d+)"[\s\S]*?<option value="([^"]+)" selected/g)) o[`section.${m[1]}`] = m[2];
    return o;
  };
  r = await post('/admin/homepage', { ...(await layoutForm([['quote', { text: 'Made-up words.' }]])) }, 'admin');
  check('kept parts: an ordinary save keeps them', r.status === 200 && stored().filter((b) => b.part).length > hidden && JSON.stringify(stored()).includes('hologram'), String(stored().filter((b) => b.part).length));
  r = await post('/admin/homepage', out((await get('/admin/homepage', 'admin')).text, { action: 'reset' }), 'admin');
  check('kept parts: Restore default layout says they will be removed, and removes nothing yet', r.status === 200 && /not shown, and will be removed when you save/.test(r.text) && JSON.stringify(stored()).includes('hologram'));
  r = await post('/admin/homepage', out(r.text), 'admin');
  check('kept parts: saving after that removes them', r.status === 200 && !stored().some((b) => b.part), JSON.stringify(stored()).slice(-300));
  await saveParts();
}

/* ---- the story map ---- */
async function map(browser) {
  const now = Date.now(), ids = db.prepare('SELECT id FROM stories ORDER BY id').all().map((r) => r.id);
  const link = (states) => {
    states.forEach((state, i) => {
      const slug = `map-${state.toLowerCase()}`, had = db.prepare('SELECT id FROM churches WHERE slug=?').get(slug);
      const church = had?.id ?? Number(run("INSERT INTO churches(slug,name,type,city,state,visible,created_at,updated_at) VALUES(?,'Synthetic Church','church','Sample Town',?,1,?,?)", slug, state, now, now).lastInsertRowid);
      for (const id of ids.filter((_, n) => n % states.length === i)) run("UPDATE stories SET church_id=?, church='Synthetic Church', rev=rev+1 WHERE id=?", church, id);
    });
    flush();
  };
  for (const states of [['IA', 'MO'], ['IA', 'MO', 'NE', 'KS', 'IL', 'MN', 'WI', 'AR', 'SD'], ['IA', 'MO', 'NE', 'KS', 'CA', 'TX', 'FL', 'NY', 'ME', 'WA', 'HI', 'AK', 'CO', 'GA', 'OH']]) {
    link(states); await saveParts();
    for (const width of [360, 1280]) {
      const { context, page } = await visit(browser, '/', { width, reduce: true });
      const m = await page.evaluate((k) => {
        const root = document.getElementById(k), box = (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height, right: r.right, left: r.left, top: r.top }; };
        const tiles = Object.fromEntries([...root.querySelectorAll('[data-place]')].map((e) => [e.querySelector('.ip-code').textContent, { ...box(e), text: e.textContent.replace(/\s+/g, ' ').trim(), level: Number(e.dataset.level), count: Number(e.querySelector('strong').textContent) }]));
        const around = [...root.querySelectorAll('.ip-near')].map(box), list = box(root.querySelector('.ip-placelist:not(.ip-off)')), board = box(root.querySelector('.ip-mapbox'));
        return { tiles, around, list, board, wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, photos: root.querySelectorAll('.ip-placelist:not(.ip-off) .ip-shot img').length };
      }, KEYS.map);
      const t = m.tiles, every = Object.values(t);
      const placed = t.IA.y < t.MO.y && Math.abs(t.IA.x - t.MO.x) < 1 && (!t.NE || (t.NE.x < t.MO.x && Math.abs(t.NE.y - t.MO.y) < 1)) && (!t.CA || (t.CA.x < t.CO.x && t.CO.x < t.MO.x && t.ME.x > t.OH.x && t.ME.y < t.FL.y && t.TX.y > t.KS.y && t.WA.y < t.CA.y));
      check(`map, ${states.length} states, ${width}: every state is one tile in its place, at least 44px, with its name and count`, every.length === states.length && placed && every.every((e) => e.w >= 43.5 && e.h >= 43.5 && /^[A-Z]{2} [A-Z][A-Za-z ]+ \d+ stor(y|ies)$/.test(e.text)) && m.wide <= 0 && m.photos > 0, JSON.stringify({ placed, wide: m.wide, small: every.filter((e) => e.w < 43.5 || e.h < 43.5), texts: every.map((e) => e.text) }));
      check(`map, ${states.length} states, ${width}: darker for more, and the stories ${width > 1000 ? 'beside' : 'below'} it`, every.every((a) => every.every((b) => a.count <= b.count || a.level >= b.level)) && (width > 1000 ? m.list.left >= m.board.right && Math.abs(m.list.top - m.board.top) < 40 : m.list.top > m.board.top + m.board.h - 60), JSON.stringify([m.list, m.board]));
      await context.close();
    }
  }
  {
    const { context, page } = await visit(browser, '/', { width: 390, reduce: true });
    await page.addStyleTag({ content: 'html{font-size:200%}' });
    const broken = await page.evaluate((k) => [...document.querySelectorAll(`#${k} [data-place] :is(.ip-code, strong)`)].filter((e) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((b) => Math.round(b.top))).size !== 1 || r.getBoundingClientRect().width > e.closest('[data-place]').getBoundingClientRect().width; }).map((e) => e.textContent), KEYS.map);
    check('map, 390 and 200% text: the two letters and the number stay on one line inside their tile', !broken.length, broken.join(' '));
    await context.close();
  }
  link(['IA', 'MO']);
  // By group: not states, so a tidy row of tiles.
  run("INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1", JSON.stringify({ on: ['groups'] }));
  ['North', 'South', 'A sample group with a rather long name'].forEach((name, i) => {
    run('INSERT INTO site_groups(key,name,position) VALUES(?,?,?)', `sample-${i}`, name, i);
    for (const id of ids.filter((_, n) => n % 3 === i)) run('UPDATE stories SET group_key=?, rev=rev+1 WHERE id=?', `sample-${i}`, id);
  });
  flush(); await delay(1200); await saveParts(all().map(([t, f]) => [t, t === 'map' ? { ...f, mapBy: 'group' } : f]));
  for (const width of [360, 1280]) {
    const { context, page } = await visit(browser, '/', { width, reduce: true });
    const m = await page.evaluate((k) => { const r = document.getElementById(k); return { tiles: [...r.querySelectorAll('[data-place]')].map((e) => { const b = e.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height), e.scrollWidth - e.clientWidth, e.textContent.replace(/\s+/g, ' ').trim()]; }), near: r.querySelectorAll('.ip-near').length, wide: document.documentElement.scrollWidth - document.documentElement.clientWidth }; }, KEYS.map);
    check(`map by group, ${width}: a tile for each group with its count, no states around it`, m.tiles.length === 3 && !m.near && m.wide <= 0 && m.tiles.every((t) => t[1] >= 44 && t[2] <= 0 && /\d+ stor/.test(t[3])), JSON.stringify(m));
    if (process.env.SHOTS) await page.locator(`#${KEYS.map}`).screenshot({ path: `${process.env.SHOTS}/map-groups-${width}.png` });
    await context.close();
  }
  await saveParts();
}

/* ---- every color theme and style set: axe and contrast ---- */
async function looks(browser) {
  const axe = process.env.AXE_JS ? fs.readFileSync(process.env.AXE_JS, 'utf8') : null;
  if (!axe) console.log('SKIP axe in the looks: set AXE_JS');
  const found = [], low = []; let pieces = 0;
  // Contrast by the browser's own colors, color-mix included: each text against the nearest painted ground behind it.
  const contrast = () => {
    const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = (v, under = [255, 255, 255]) => { c.clearRect(0, 0, 1, 1); c.fillStyle = `rgb(${under})`; c.fillRect(0, 0, 1, 1); c.fillStyle = v; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    const light = (v) => { const f = v.map((n) => (n /= 255) <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
    const ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const clear = (v) => v === 'transparent' || /(?:,|\/) ?0\)$/.test(v);
    const ground = (el) => { for (let e = el; e; e = e.parentElement) { const v = getComputedStyle(e).backgroundColor; if (!clear(v)) return rgba(v); } return [255, 255, 255]; };
    const out = [];
    for (const el of document.querySelectorAll('.ip *')) {
      if (!el.checkVisibility() || el.matches('.sr-only')) continue;
      const s = getComputedStyle(el), where = `${el.closest('.ip').id} ${el.tagName}.${el.className}`;
      if ([...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) {
        const size = parseFloat(s.fontSize), min = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700) ? 3 : 4.5, g = ground(el);
        out.push([where, ratio(rgba(s.color, g), g), min]);
      }
      if (el.matches('.ip-choice, .ip-btn:not([aria-disabled=true], :disabled), [data-place]') && s.borderTopStyle === 'solid') out.push([`${where} edge`, Math.max(ratio(rgba(s.borderTopColor), ground(el.parentElement)), ratio(ground(el), ground(el.parentElement))), 3]);
    }
    return out;
  };
  const LOOKS = [...['current', 'wheat', 'cedar', 'brick'].map((theme) => [theme, theme, {}]), ...STYLE_SETS.filter((s) => s.key !== 'today').map((s, i) => [s.key, ['current', 'wheat', 'cedar', 'brick'][i % 4], s.design])];
  for (const [name, theme, design] of LOOKS) {
    const r = await save(design, 'admin', { theme });
    if (r.status !== 200) { found.push(`${name}: not saved ${r.status}`); continue; }
    for (const width of [1280, 390]) {
      const { context, page } = await visit(browser, '/', { width, height: 900, reduce: true });
      const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
      const read = async (state) => {
        for (const [where, value, min] of await page.evaluate(contrast)) { pieces++; if (value < min - 0.005) low.push(`${name} ${width} ${state}: ${where} ${value.toFixed(2)} of ${min}`); }
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (over > 0) found.push(`${name} ${width} ${state}: ${over}px too wide`);
        if (!axe) return;
        if (!(await page.evaluate(() => !!window.axe))) await page.addScriptTag({ content: axe });
        found.push(...(await page.evaluate(async () => (await window.axe.run({ include: ['.ip'] })).violations.map((v) => `${v.id}: ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(', ')}`))).map((v) => `${name} ${width} ${state}: ${v}`));
      };
      await read('as loaded');
      await page.locator(`#${KEYS.quiz}`).getByRole('button', { name: 'David' }).click();
      await page.locator(`#${KEYS.flipbook}`).getByRole('button', { name: 'Turn page' }).click();
      await page.locator(`#${KEYS.map} [data-place="1"]`).click();
      await page.locator(`#${KEYS.poll}`).getByLabel('Music in worship').check();
      await read('in use');
      found.push(...errors.map((e) => `${name} ${width}: ${e}`));
      if (process.env.SHOTS && width === 1280) await page.locator(`#${KEYS.map}`).screenshot({ path: `${process.env.SHOTS}/look-map-${name}.png` });
      await context.close();
    }
  }
  check(`looks: axe finds nothing and nothing sticks out in ${LOOKS.length} color themes and style sets`, !found.length && LOOKS.length >= 11, found.slice(0, 12).join('\n     '));
  check(`looks: every text and control edge has its contrast (${pieces} measured)`, !low.length && pieces > 1500, [...new Set(low)].slice(0, 12).join('\n     '));
  await save({});
}

/* ---- L2: both limits, from many made-up connections ---- */
async function limits() {
  const poll = pollId(await homeHtml());
  const vote = async (from, fields = {}) => { const res = await fetch(`${BASE}/api/poll`, { method: 'POST', headers: { origin: BASE, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'x-forwarded-for': from }, body: new URLSearchParams({ part: KEYS.poll, poll, choice: '0', ...fields }) }); return { status: res.status, message: (await res.json().catch(() => ({}))).message ?? '' }; };
  const many = async (list) => { const out = []; for (let i = 0; i < list.length; i += 50) out.push(...await Promise.all(list.slice(i, i + 50).map((a) => vote(...a)))); return out; };
  let r = await many(Array.from({ length: 41 }, () => ['192.0.2.1']));
  check('limits: one connection may send 40 in ten minutes, then is told so', r.slice(0, 40).every((x) => x.status === 200) && r[40].status === 429 && /this connection/.test(r[40].message), `${r.map((x) => x.status).join()} ${r[40].message}`);
  r = await many(Array.from({ length: 41 }, (_, i) => [`2001:db8:1:2:${(i + 1).toString(16)}::${i + 5}`]));
  check('limits: the addresses of one IPv6 network count as one connection, another network does not', r.filter((x) => x.status === 429).length === 1 && (await vote('2001:db8:1:3::1')).status === 200, r.map((x) => x.status).join());
  // 400 bad votes from other connections must not use up the places of good ones.
  r = await many(Array.from({ length: 400 }, (_, i) => [`198.51.${100 + (i >> 8)}.${i & 255}`, { choice: '99' }]));
  check('limits: a vote that is not valid is refused as such', r.every((x) => x.status === 400));
  const left = 3000 - 40 - 40 - 1;
  r = await many(Array.from({ length: left }, (_, i) => [`203.${i >> 8}.113.${i & 255}`]));
  const last = await vote('203.200.113.9');
  check('limits: 3,000 good votes in ten minutes are counted for the whole site, bad ones never use a place', r.every((x) => x.status === 200), `${r.filter((x) => x.status !== 200).length} refused`);
  check('limits: the next one is told that many people are voting, not that its connection did too much', last.status === 429 && /Very many people/.test(last.message) && !/connection/.test(last.message), `${last.status} ${last.message}`);
}
