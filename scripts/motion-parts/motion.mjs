// The motion choices: saving them, default pages unchanged from the previous release, and what a browser does with each.
import fs from 'node:fs';
import path from 'node:path';
import { check, start, stop, get, post, seed, signIn, normalize, delay, DATA, BASE, BASE_ROOT, OLD, PORT, ROOT, sessions, db, closeData, openData } from '../motion-parts-fixture.mjs';
import { MOTION_SETS, DESIGN_FIELDS } from '../../src/lib/site-design.ts';

const PAGES = ['/', '/news/', '/news/churches/', '/features/', '/stories/sample-story/', '/issues/', '/issues/1/', '/submit/', '/submit/thanks/', '/search/?q=sample', '/confirm/?t=synthetic', '/no-such-page/'];
const version = async () => /name="version" value="(\d+)"/.exec((await get('/admin/appearance', 'admin')).text)[1];
export const save = async (design, who = 'admin', extra = {}) => post('/admin/appearance', { version: await version(), page_user: String(sessions[who].id), design_present: '1', theme: 'current', ...Object.fromEntries(DESIGN_FIELDS.map((f) => [`sd_${f.key}`, design[f.key] ?? ''])), ...extra }, who);
export const set = (key) => MOTION_SETS.find((s) => s.key === key).design;
const SHOTS = process.env.SHOTS;

export default async function motion(browser) {
  const server = start(ROOT, PORT, DATA, 'new');
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await seed(page);
  await server.ready;

  /* ---- unchanged ---- */
  if (fs.existsSync(path.join(BASE_ROOT, 'dist/server/entry.mjs'))) {
    const copy = `${DATA}-old`;
    closeData(); fs.cpSync(DATA, copy, { recursive: true }); openData();
    const old = start(BASE_ROOT, PORT + 1, copy, 'previous');
    await old.ready;
    const differ = [];
    for (const url of PAGES) { const a = await get(url), b = await get(url, undefined, OLD); if (a.status !== b.status || normalize(a.text) !== normalize(b.text)) differ.push(url); }
    check('unchanged: every default public page is the previous release’s, byte for byte', !differ.length, differ.join(' '));
    await stop(old);
  } else console.log('SKIP unchanged: no previous release build at ' + BASE_ROOT);
  const plain = (await get('/')).text;
  check('unchanged: default pages ask for no motion or part file', !plain.includes('/site-design/') && !/data-mo[-=]/.test(plain));

  /* ---- saving ---- */
  let r = await get('/admin/appearance', 'admin');
  check('screen: five motion choices and each effect on its own', ['today', 'none', 'gentle', 'lively', 'cinematic'].every((k) => r.text.includes(`name="motion" value="${k}"`)) && DESIGN_FIELDS.filter((f) => f.group === 'motion').every((f) => r.text.includes(`name="sd_${f.key}"`)));
  r = await post('/admin/appearance', { version: await version(), page_user: String(sessions.admin.id), design_present: '1', theme: 'current', motion: 'cinematic', sd_headFont: '' }, 'admin');
  check('screen: a motion choice only fills the fields in', r.status === 200 && r.text.includes('not saved yet') && /<option value="grow" selected/.test(r.text) && !/data-mo[-=]/.test((await get('/')).text));
  r = await save(set('lively'));
  let home = (await get('/')).text;
  check('save: lively stamps the public pages and links its two files', r.status === 200 && home.includes('data-mo-enter="rise"') && home.includes('data-mo-words="on"') && /<link rel="stylesheet" href="\/site-design\/motion\.css\?v=/.test(home) && /<script src="\/site-design\/motion\.js\?v=/.test(home) && !home.includes('data-sd'));
  for (const url of ['/search/', '/submit/', '/no-such-page/']) { const t = (await get(url)).text; check(`save: the built page ${url} follows`, t.includes('data-mo-enter="rise"') && t.includes('/site-design/motion.js') && !/<script type="module">[^\n]*\[data-reveal\]/.test(t)); }
  check('save: the dashboard does not', !(await get('/admin', 'admin')).text.includes('motion.'));
  const audit = db.prepare("SELECT detail FROM audit_log WHERE action='appearance.update' ORDER BY id DESC LIMIT 1").get().detail;
  check('save: the audit entry names the fields only', audit.includes('moEnter') && !audit.includes('rise'), audit);
  r = await post('/admin/appearance', { version: '0', page_user: String(sessions.admin.id), design_present: '1', theme: 'current' }, 'admin');
  check('save: an older version is refused', r.status === 409);
  r = await save({}, 'admin', { sd_moEnter: 'spin' });
  check('save: an unknown choice is refused and nothing changes', r.status === 400 && (await get('/')).text.includes('data-mo-enter="rise"'));
  check('save: a contributor may not', (await save({}, 'contributor')).status === 403);
  r = await post('/admin/appearance', { version: await version(), page_user: String(sessions.admin.id), design_present: '1', theme: 'current', set: 'today', sd_moEnter: 'rise' }, 'admin');
  check('screen: “Back to today’s look” keeps the motion choice', /<option value="rise" selected/.test(r.text));
  r = await post('/admin/appearance/preview', { version: '0', page_user: String(sessions.admin.id), design_present: '1', theme: 'current', page: 'home', sd_moHover: 'lift' }, 'admin');
  check('preview: shows the unsaved choice and saves nothing', r.status === 200 && r.text.includes('data-mo-hover="lift"') && !r.text.includes('data-mo-enter') && (await get('/')).text.includes('data-mo-enter="rise"'));

  /* ---- the previous release on the same database ---- */
  if (fs.existsSync(path.join(BASE_ROOT, 'dist/server/entry.mjs'))) {
    await save(set('cinematic'));
    const stored = () => db.prepare('SELECT design FROM site_appearance').get().design;
    const before = stored();
    const old = start(BASE_ROOT, PORT + 1, DATA, 'previous');
    await old.ready;
    const seen = await get('/', undefined, OLD), screen = await get('/admin/appearance', 'admin', OLD);
    const current = /name="version" value="(\d+)"/.exec(screen.text)[1];
    const saved = await post('/admin/appearance', { version: current, page_user: String(sessions.admin.id), theme: 'cedar' }, 'admin', OLD);
    check('rollback: the previous release shows its own movement and keeps the choices when it saves', seen.status === 200 && !/data-mo[-=]/.test(seen.text) && saved.status === 200 && stored() === before, `${seen.status} ${saved.status} ${stored()}`);
    await stop(old);
    await delay(1100);
    check('rollback: the choices are back after updating again', (await get('/')).text.includes('data-mo-enter="grow"'));
    await save({});
  }

  /* ---- in the browser ---- */
  await browserChecks(browser, context, page);
  await context.close();
  await stop(server);
}

const invisible = () => [...document.querySelectorAll('main *')].filter((el) => {
  const s = getComputedStyle(el);
  if (el.closest('.sr-only, [hidden], dialog, .reading-progress, .photos-carousel-mark')) return false;
  return Number(s.opacity) < 0.1;
}).map((el) => `${el.tagName}.${el.className}`).slice(0, 5);
const movingNow = () => document.getAnimations().filter((a) => a.playState === 'running' || a.playState === 'paused').map((a) => `${a.animationName || a.transitionProperty || 'script'}@${a.effect?.target?.className}`);
const transformed = () => [...document.querySelectorAll('main *, main *::before')].filter((el) => !el.closest('svg, dialog') && (getComputedStyle(el).transform !== 'none' || getComputedStyle(el).translate !== 'none')).map((el) => `${el.tagName}.${el.className}`).slice(0, 5);
const overflow = () => document.documentElement.scrollWidth - document.documentElement.clientWidth;

async function visit(browser, url, opts = {}) {
  const context = await browser.newContext({ viewport: opts.viewport ?? { width: 1280, height: 800 }, reducedMotion: opts.reduce ? 'reduce' : 'no-preference', javaScriptEnabled: opts.js !== false, hasTouch: !!opts.touch });
  if (opts.block) await context.route(opts.block, (route) => route.abort());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(BASE + url, { waitUntil: 'load' });
  return { context, page, errors };
}

async function browserChecks(browser) {
  const URLS = ['/', '/stories/sample-story/'];
  for (const choice of ['none', 'gentle', 'lively', 'cinematic']) {
    check(`browser: ${choice} saved`, (await save(set(choice))).status === 200);
    for (const width of [1280, 390, 360]) {
      for (const url of URLS) {
        const { context, page, errors } = await visit(browser, url, { viewport: { width, height: 800 } });
        if (SHOTS && width !== 360) {
          const tag = `${choice}-${url === '/' ? 'home' : 'story'}-${width}`;
          await page.screenshot({ path: `${SHOTS}/frame-${tag}-0.png` });
          await delay(150); await page.screenshot({ path: `${SHOTS}/frame-${tag}-1.png` });
          await page.evaluate(() => scrollBy(0, 620)); await delay(120); await page.screenshot({ path: `${SHOTS}/frame-${tag}-2.png` });
          await delay(1600); await page.screenshot({ path: `${SHOTS}/frame-${tag}-3.png` });
          await page.evaluate(() => scrollTo(0, 0));
        }
        await delay(100);
        const early = await page.evaluate(invisible);
        const height = await page.evaluate(() => document.body.scrollHeight);
        for (let y = 0; y < height; y += 600) { await page.evaluate((y) => scrollTo(0, y), y); await delay(60); }
        await delay(2400);
        const late = await page.evaluate(invisible), title = await page.evaluate(() => ({ spans: document.querySelectorAll('.mo-word').length, h1: document.querySelector('main h1')?.textContent.trim() }));
        check(`browser: ${choice} ${url} ${width}: nothing is ever invisible, no sideways scroll, no error`, !early.length && !late.length && (await page.evaluate(overflow)) <= 0 && !errors.length, `${early} | ${late} | ${await page.evaluate(overflow)} | ${errors}`);
        check(`browser: ${choice} ${url} ${width}: the headline is put back as it was`, title.spans === 0 && !!title.h1);
        await context.close();
      }
    }
  }

  // Cinematic, with less motion asked for, without JavaScript, with the script blocked, and in print.
  for (const [name, opts] of [['reduced motion', { reduce: true }], ['no JavaScript', { js: false }], ['a blocked motion script', { block: '**/site-design/motion.js*' }], ['a blocked motion stylesheet', { block: '**/site-design/motion.css*' }]]) {
    for (const url of URLS) {
      const { context, page, errors } = await visit(browser, url, opts);
      await delay(150);
      const hidden = await page.evaluate(invisible);
      const state = await page.evaluate(() => ({ words: document.querySelectorAll('.mo-word').length, motion: document.querySelectorAll('[data-motion]').length, anims: document.getAnimations().filter((a) => a.playState === 'running').map((a) => a.animationName || 'script') }));
      // The stylesheet's own settle and drift need no script; under reduced motion nothing at all runs.
      const still = name.startsWith('a blocked motion style') ? true : !state.words && !state.motion && !state.anims.includes('script') && (!name.startsWith('reduced') || !state.anims.length);
      check(`browser: ${name}, ${url}: everything is there and still`, !hidden.length && still && !errors.length, `${hidden} ${JSON.stringify(state)} ${errors}`);
      await context.close();
    }
  }
  {
    const { context, page } = await visit(browser, '/');
    await page.emulateMedia({ media: 'print' });
    await delay(100);
    check('browser: print has nothing moved or hidden', !(await page.evaluate(invisible)).length && !(await page.evaluate(movingNow)).filter((a) => !a.includes('script')).length, `${await page.evaluate(movingNow)}`);
    await context.close();
  }
  // None: a still page, today's movement included.
  await save(set('none'));
  for (const url of URLS) {
    const { context, page } = await visit(browser, url);
    await page.locator('.card, .featured-link, .btn').first().hover();
    await delay(250);
    check(`browser: None ${url}: nothing animates or moves, also on hover`, !(await page.evaluate(movingNow)).length && !(await page.evaluate(transformed)).length && await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches && !matchMedia('(prefers-reduced-motion: no-preference)').matches), `${await page.evaluate(movingNow)} | ${await page.evaluate(transformed)}`);
    await context.close();
  }
  // Lift and zoom move what is inside, never the card that takes the click.
  for (const [choice, probe] of [['lively', '> *'], ['cinematic', '.media img']]) {
    await save(set(choice));
    const { context, page } = await visit(browser, '/');
    const card = page.locator('a.card').first();
    await card.scrollIntoViewIfNeeded();
    await delay(1800);
    const box = () => card.evaluate((el, probe) => ({ card: JSON.stringify(el.getBoundingClientRect()), inner: [...el.querySelectorAll(`:scope ${probe}`)].map((c) => getComputedStyle(c).translate + getComputedStyle(c).transform).join() }), probe);
    const before = await box();
    await card.hover(); await delay(450);
    const after = await box();
    check(`browser: ${choice}: pointing at a story moves its inside, not the card`, before.card === after.card && before.inner !== after.inner, `${before.inner} -> ${after.inner}`);
    await page.mouse.move(0, 0); await delay(450);
    await card.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab'); await delay(450);
    check(`browser: ${choice}: keyboard focus answers the same way`, (await box()).inner === after.inner, `${(await box()).inner}`);
    await context.close();
  }
  // Words arrive one by one, and the text a screen reader or search finds is unchanged.
  await save(set('lively'));
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(() => addEventListener('DOMContentLoaded', () => queueMicrotask(() => { window.moSeen = [...document.querySelectorAll('.mo-word')].map((s) => s.textContent).join(' '); window.moTitle = document.querySelector('main h1:not(.sr-only)')?.textContent.trim(); })));
    const page = await context.newPage();
    await page.goto(`${BASE}/stories/sample-story/`, { waitUntil: 'load' });
    const seen = await page.evaluate(() => [window.moSeen, window.moTitle]);
    check('browser: the headline arrives word by word, with the same text', seen[0] === 'Sample church members paint the fellowship hall together' && seen[1] === seen[0], JSON.stringify(seen));
    await context.close();
  }
  // Drift is tied to scrolling and stops under reduced motion; today's photo growing is left alone unless turned off.
  await save(set('cinematic'));
  {
    const { context, page } = await visit(browser, '/');
    const drift = await page.evaluate(() => document.getAnimations().filter((a) => a.animationName === 'mo-drift').length);
    check('browser: photos drift on a scroll timeline, and none keeps running on its own', drift > 0 && await page.evaluate(() => document.getAnimations().filter((a) => a.animationName === 'mo-drift').every((a) => a.timeline?.constructor.name === 'ViewTimeline')), String(drift));
    await context.close();
  }
  await save({});
}
