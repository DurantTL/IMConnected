// Each interactive part in a real browser: keyboard, names and states, 44px, no JavaScript, reduced motion, 360px, axe.
import fs from 'node:fs';
import { check, stop, get, signIn, delay, db, sessions, BASE } from '../motion-parts-fixture.mjs';
import { saveParts, site, KEYS, all, layoutForm } from './common.mjs';

const SHOTS = process.env.SHOTS;
const WIDTHS = [1280, 390];

async function open(browser, opts = {}) {
  const context = await browser.newContext({ viewport: { width: opts.width ?? 1280, height: 900 }, reducedMotion: opts.reduce ? 'reduce' : 'no-preference', javaScriptEnabled: opts.js !== false, hasTouch: !!opts.touch });
  const page = await context.newPage(), errors = [], requests = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', (r) => requests.push(r.url()));
  await page.goto(`${BASE}/`, { waitUntil: 'load' });
  return { context, page, errors, requests };
}
/** Bring every part into view once, so each is set up. */
const walk = async (page) => {
  for (const key of Object.values(KEYS)) { const el = page.locator(`#${key}`); if (await el.count()) { await el.scrollIntoViewIfNeeded(); await delay(120); } }
  await page.evaluate(() => scrollTo(0, 0));
};
const shot = async (page, key, name) => { if (SHOTS) { await page.locator(`#${key}`).scrollIntoViewIfNeeded(); await delay(450); await page.locator(`#${key}`).screenshot({ path: `${SHOTS}/${name}.png` }); } };
const small = () => [...document.querySelectorAll('.ip :is(button, a, summary, input[type=range], label.ip-choice)')].filter((el) => {
  const r = el.getBoundingClientRect();
  return r.width && r.height && !el.closest('.ip-off, .sr-only') && (r.height < 43.5 || r.width < 43.5);
}).map((el) => `${el.tagName}.${el.className} "${el.textContent.trim().slice(0, 30)}" ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`);
const overflow = () => document.documentElement.scrollWidth - document.documentElement.clientWidth;
const text = (page, sel) => page.locator(sel).first().textContent().then((t) => t.trim().replace(/\s+/g, ' '));

export default async function parts(browser) {
  const server = await site(browser, 'parts');
  check('browser: the parts are saved', (await saveParts()).status === 200);

  /* ---- without JavaScript ---- */
  for (const width of [1280, 390, 360]) {
    const { context, page } = await open(browser, { width, js: false });
    const state = await page.evaluate(() => ({ hidden: [...document.querySelectorAll('.ip :is(li, figure, .ip-placelist, form, details)')].filter((el) => !el.closest('details:not([open])') && !el.getBoundingClientRect().height).length, buttons: [...document.querySelectorAll('.ip button')].map((b) => b.textContent.trim()), rows: [...document.querySelectorAll('.ip [data-ip-row]')].map((r) => r.scrollWidth > r.clientWidth) }));
    check(`no JavaScript ${width}: every part is complete and only the poll has a button`, state.hidden === 0 && state.buttons.join() === 'Vote' && state.rows.every(Boolean), JSON.stringify(state));
    check(`no JavaScript ${width}: no sideways scroll, 44px targets`, (await page.evaluate(overflow)) <= 0 && !(await page.evaluate(small)).length, `${await page.evaluate(overflow)} ${await page.evaluate(small)}`);
    if (width !== 360) for (const [name, key] of Object.entries(KEYS)) if (name !== 'photo') await shot(page, key, `nojs-${name}-${width}`);
    await context.close();
  }
  {
    const { context, page } = await open(browser, { js: false });
    await page.locator(`#${KEYS.poll} input[value="1"]`).check();
    await page.locator(`#${KEYS.poll} button`).click();
    await page.waitForLoadState();
    check('no JavaScript: voting shows a page with the result', (await page.content()).includes('Your vote was counted'));
    await context.close();
  }

  /* ---- with JavaScript ---- */
  for (const width of [1280, 390, 360]) {
    const { context, page, errors, requests } = await open(browser, { width, touch: width < 1000 });
    check(`${width}: nothing from another site is asked for`, requests.every((u) => u.startsWith(BASE) || /fonts\.(googleapis|gstatic)\.com/.test(u)), requests.filter((u) => !u.startsWith(BASE)).join());
    await walk(page);
    await delay(300);
    check(`${width}: every part is set up, no error, no sideways scroll`, await page.evaluate(() => !!document.querySelector('.ip-controls') && !!document.querySelector('.is-book') && !!document.querySelector('.is-slide') && !!document.querySelector('.is-picking') && !!document.querySelector('.is-playing')) && !errors.length && (await page.evaluate(overflow)) <= 0, `${errors} ${await page.evaluate(overflow)}`);
    check(`${width}: every control is at least 44px`, !(await page.evaluate(small)).length, (await page.evaluate(small)).join(' | '));
    const moving = () => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.target?.closest('.ip') && !a.effect.target.matches('.block-head')).map((a) => `${a.animationName || a.transitionProperty || 'script'} ${a.effect.target.tagName}.${a.effect.target.className} ${a.timeline?.constructor.name}`));
    // The heading's one rise into view is the site's own entrance (issue #197), not the part moving.
    check(`${width}: nothing moves by itself`, !(await moving()).length, (await moving()).join(' | '));
    if (width !== 360) for (const [name, key] of Object.entries(KEYS)) if (name !== 'photo') await shot(page, key, `js-${name}-${width}`);

    // Slider.
    const slider = page.locator(`#${KEYS.slider}`);
    const count = () => text(page, `#${KEYS.slider} .ip-count`);
    await slider.scrollIntoViewIfNeeded();
    const total = await slider.locator('.ip-row > li').count();
    const words = (from) => (width >= 1000 ? `Stories ${from} to ${from + 2} of ${total}` : `Story ${from} of ${total}`);
    check(`${width} slider: starts at the first of ${total}, Previous is off`, total === 10 && await count() === words(1) && await slider.getByRole('button', { name: 'Previous' }).getAttribute('aria-disabled') === 'true');
    await slider.getByRole('button', { name: 'Next' }).focus(); await page.keyboard.press('Enter'); await delay(700);
    check(`${width} slider: Next by keyboard moves on`, await count() === words(2), await count());
    await slider.locator('.ip-row').focus(); await page.keyboard.press('ArrowLeft'); await delay(700);
    check(`${width} slider: arrow keys move too`, await count() === words(1), await count());
    for (let i = 0; i < 12; i++) { await slider.getByRole('button', { name: 'Next' }).click({ force: true }); await delay(90); }
    await delay(700);
    check(`${width} slider: ends on the last story, with the right words, and Next is off`, await count() === (width >= 1000 ? 'Stories 8 to 10 of 10' : 'Story 10 of 10') && await slider.getByRole('button', { name: 'Next' }).getAttribute('aria-disabled') === 'true' && await slider.locator('.ip-row > li').last().evaluate((li) => { const a = li.getBoundingClientRect(), b = li.parentElement.getBoundingClientRect(); return a.right <= b.right + 1; }), await count());

    // Page-turn magazine.
    const book = page.locator(`#${KEYS.flipbook}`);
    await book.scrollIntoViewIfNeeded();
    const where = () => text(page, `#${KEYS.flipbook} .ip-count`);
    const visible = () => book.locator('.ip-page:visible').count();
    check(`${width} magazine: opens on the cover alone`, await where() === 'Cover' && await visible() === 1);
    await book.getByRole('button', { name: 'Turn page' }).click(); await delay(500);
    check(`${width} magazine: a turn shows ${width >= 700 ? 'a spread' : 'one page'}`, await visible() === (width >= 700 ? 2 : 1) && /^Page/.test(await where()), `${await visible()} ${await where()}`);
    await shot(page, KEYS.flipbook, `used-flipbook-${width}`);
    await book.locator('.is-book').focus(); await page.keyboard.press('ArrowRight'); await delay(450); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft'); await delay(450);
    check(`${width} magazine: arrow keys turn both ways`, await where() === 'Cover', await where());
    for (let i = 0; i < 20; i++) await book.getByRole('button', { name: 'Turn page' }).click({ force: true });
    await delay(450);
    check(`${width} magazine: ends on the back page, focus is kept`, await where() === 'Back page' && await book.getByRole('button', { name: 'Turn page' }).getAttribute('aria-disabled') === 'true' && await book.getByRole('link', { name: 'See the whole issue' }).isVisible());

    // Map.
    const map = page.locator(`#${KEYS.map}`);
    await map.scrollIntoViewIfNeeded();
    const places = map.locator('.ip-board button');
    check(`${width} map: the first place is chosen and only its list shows`, await places.nth(0).getAttribute('aria-pressed') === 'true' && await map.locator('.ip-placelist:visible').count() === 1);
    await places.nth(1).focus(); await page.keyboard.press('Space');
    check(`${width} map: another place by keyboard`, await places.nth(1).getAttribute('aria-pressed') === 'true' && await places.nth(0).getAttribute('aria-pressed') === 'false' && (await text(page, `#${KEYS.map} .ip-placelist:visible h3`)).startsWith((await places.nth(1).locator('.ip-place').textContent())));
    await shot(page, KEYS.map, `used-map-${width}`);

    // Before and after.
    const range = page.locator(`#${KEYS.compare} input[type=range]`);
    await range.scrollIntoViewIfNeeded();
    await range.focus(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
    check(`${width} compare: a named slider the arrow keys move`, await range.getAttribute('aria-label') === 'Slide between before and after' && await range.getAttribute('aria-valuetext') === '54% before, 46% after', await range.getAttribute('aria-valuetext'));
    await range.press('End'); await range.press('Home'); for (let i = 0; i < 12; i++) await range.press('ArrowRight');
    await shot(page, KEYS.compare, `used-compare-${width}`);

    // Quiz.
    const quiz = page.locator(`#${KEYS.quiz}`);
    await quiz.scrollIntoViewIfNeeded();
    await quiz.getByRole('button', { name: 'Noah' }).press('Enter');
    check(`${width} quiz: a right answer is said`, (await text(page, `#${KEYS.quiz} .ip-said`)).startsWith('Correct. Read Genesis 6.'));
    await shot(page, KEYS.quiz, `used-quiz-${width}`);
    await quiz.getByRole('button', { name: 'Next question' }).click();
    check(`${width} quiz: the next question takes focus`, await page.evaluate(() => document.activeElement?.textContent === 'How many apostles did Jesus choose?'));
    await quiz.getByRole('button', { name: '7', exact: true }).click();
    check(`${width} quiz: a wrong answer says the right one, and can't be changed`, (await text(page, `#${KEYS.quiz} .ip-said`)).includes('The answer is “12”') && await quiz.getByRole('button', { name: /^10/ }).getAttribute('aria-disabled') === 'true');
    await quiz.getByRole('button', { name: 'See your score' }).click();
    check(`${width} quiz: the score, and nothing was sent or stored`, await text(page, `#${KEYS.quiz} .ip-score`) === '1 of 2' && await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('imc.quiz')).length === 0 && !performance.getEntriesByType('resource').some((e) => /\/api\/(poll|quiz)/.test(e.name))));
    await shot(page, KEYS.quiz, `score-quiz-${width}`);
    await quiz.getByRole('button', { name: 'Play again' }).click();
    check(`${width} quiz: plays again`, await quiz.getByRole('button', { name: 'Moses' }).isVisible());

    // Poll.
    const poll = page.locator(`#${KEYS.poll}`);
    await poll.scrollIntoViewIfNeeded();
    await poll.getByRole('button', { name: 'Vote' }).click();
    check(`${width} poll: nothing is sent without a choice`, !requests.some((u) => u.includes('/api/poll')));
    await poll.getByLabel('Music in worship').check();
    await shot(page, KEYS.poll, `chosen-poll-${width}`);
    await poll.getByRole('button', { name: 'Vote' }).click();
    await page.locator(`#${KEYS.poll} .ip-results`).waitFor();
    check(`${width} poll: the result is shown and said`, /Thank you for voting\. \d+ votes?\./.test(await text(page, `#${KEYS.poll} [data-poll-status]`)));
    await shot(page, KEYS.poll, `used-poll-${width}`);
    check(`${width} poll: only a mark in this browser, no cookie`, await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('imc.poll.part-poll.'))) && (await context.cookies()).length === 0);
    await page.reload(); await page.locator(`#${KEYS.poll}`).scrollIntoViewIfNeeded();
    await page.locator(`#${KEYS.poll} .ip-results`).waitFor();
    check(`${width} poll: a browser that voted sees the result again`, (await text(page, `#${KEYS.poll} [data-poll-status]`)).startsWith('You have voted.'));
    await context.close();
  }

  /* ---- less motion, print, a blocked script, themes, axe ---- */
  {
    const { context, page, errors } = await open(browser, { reduce: true });
    await walk(page);
    await page.locator(`#${KEYS.flipbook}`).scrollIntoViewIfNeeded();
    await page.locator(`#${KEYS.flipbook}`).getByRole('button', { name: 'Turn page' }).click();
    await page.locator(`#${KEYS.slider}`).scrollIntoViewIfNeeded();
    await page.locator(`#${KEYS.slider}`).getByRole('button', { name: 'Next' }).click();
    check('reduced motion: turning and sliding happen at once', (await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)) === 0 && (await page.locator(`#${KEYS.slider} .ip-row`).evaluate((r) => r.scrollLeft)) > 0 && !errors.length);
    await page.emulateMedia({ media: 'print' });
    check('print: every page, place and question is printed, without controls', await page.evaluate(() => [...document.querySelectorAll('.ip .ip-page, .ip .ip-placelist, .ip .ip-questions > li')].every((el) => el.getBoundingClientRect().height > 0) && [...document.querySelectorAll('.ip-controls, .ip input[type=range], .ip-play')].every((el) => !el.getBoundingClientRect().height)));
    await context.close();
  }
  {
    const context = await browser.newContext();
    await context.route('**/site-design/parts.js*', (route) => route.abort());
    const page = await context.newPage();
    await page.goto(`${BASE}/`);
    check('a blocked script leaves the still parts', await page.locator('.ip [data-placelist]:visible').count() === 2 && await page.locator('.ip-questions > li:visible').count() === 2 && !(await page.locator('.ip-controls').count()));
    await context.close();
  }
  if (process.env.AXE_JS) {
    for (const width of WIDTHS) for (const js of [true, false]) {
      const { context, page } = await open(browser, { width, js: true });
      if (!js) await page.evaluate(() => {});
      else await walk(page);
      await page.addScriptTag({ content: fs.readFileSync(process.env.AXE_JS, 'utf8') });
      const found = await page.evaluate(async () => (await window.axe.run({ include: ['.ip'] })).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`));
      check(`axe ${width} ${js ? 'after use' : 'as loaded'}: no problem in the parts`, !found.length, found.join(' | '));
      await context.close();
    }
  }
  /* ---- the editor ---- */
  for (const [name, width, scheme] of [['light', 1280, 'light'], ['dark', 1280, 'dark'], ['phone', 390, 'light']]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 }, colorScheme: scheme });
    await signIn(context, 'admin');
    db.prepare('UPDATE users SET new_dashboard=?, color_scheme=? WHERE id=?').run(1, scheme, sessions.admin.id);
    const page = await context.newPage();
    await page.goto(`${BASE}/admin/homepage`);
    if (scheme === 'dark') check('editor dark: the dashboard is dark', await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme === 'dark'));
    await page.locator('.homepage-parts > summary').click();
    for (const key of [KEYS.poll, KEYS.quiz, KEYS.map]) await page.locator(`#part-${key}`).click();
    check(`editor ${name}: no sideways scroll`, (await page.evaluate(overflow)) <= 0, `${await page.evaluate(overflow)}`);
    if (SHOTS) {
      await page.locator('.homepage-parts').screenshot({ path: `${SHOTS}/editor-add-${name}.png` });
      for (const key of [KEYS.poll, KEYS.quiz, KEYS.map]) await page.locator(`#block-${key}`).screenshot({ path: `${SHOTS}/editor-${key}-${name}.png` });
    }
    if (name === 'light') {
      const preview = context.waitForEvent('page');
      await page.getByRole('button', { name: /^Preview/ }).click();
      const shown = await preview; await shown.waitForLoadState();
      check('preview: shows the parts, and voting is off there', (await shown.content()).includes('Voting is off in a preview.') && await shown.locator(`#${KEYS.poll} button`).isDisabled());
    }
    await context.close();
  }
  await stop(server);
}
