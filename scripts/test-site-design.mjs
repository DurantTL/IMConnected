// Issue #282 (part one): fonts, styles and style sets of the public site. The rules, the font files, contrast over the
// combinations of themes and choices (measured from what the browser paints), saving, preview, unchanged default pages,
// an older release on the same database, every style set at phone and computer width, print and accessibility, against
// real servers on throwaway DATA_DIRs with synthetic data only.
// Run `npm run build` first. Needs Playwright (PLAYWRIGHT_ROOT, CHROMIUM_PATH) and git.
//   BASE_ROOT  a built checkout from before issue #282 (default: origin/main exported and built).
//   OLD_ROOT   a built earlier release for the rollback check (default BASE_ROOT).
//   AXE_JS     optional path to axe.min.js.   SHOTS=<dir> also writes screenshots.   PORT (default 31200, uses +1).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { DESIGN_FIELDS, DESIGN_CSS_VERSION, STYLE_SETS, normalizeDesign, readDesign, designJson, designAttrs, designStylesheets, designHead, setOf, ownFonts } from '../src/lib/site-design.ts';
import { HEAD_FONTS, TEXT_FONTS } from '../src/lib/site-fonts.ts';
import { THEME_KEYS, stampHtml, appearanceAttrs } from '../src/lib/themes.ts';

const ROOT = process.cwd(), PORT = Number(process.env.PORT || 31200), BASE = `http://localhost:${PORT}`, OLD = `http://localhost:${PORT + 1}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-design-'));
const DATA = path.join(scratch, 'data');
let checks = 0, db, browser; const failed = [], servers = [], logs = [];
const check = (name, ok, info = '') => {
  if (ok) { checks++; console.log('PASS ' + name); return; }
  console.log(`FAIL ${name}${info ? `\n     ${info}` : ''}`);
  if (process.env.KEEP_GOING) { failed.push(name); return; }
  assert.fail(name);
};
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => createHash('sha256').update(s).digest('hex');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

/* ---------- color math ---------- */
const rgb = (c) => {
  if (typeof c !== 'string') return c;
  if (c[0] === '#') { const h = c.length === 4 ? [...c.slice(1)].map((x) => x + x).join('') : c.slice(1); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); }
  throw new Error(`not a color: ${c}`);
};
const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lum = (c) => { const [r, g, b] = rgb(c).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const mix = (a, pct, b) => rgb(a).map((v, i) => Math.round(v * pct / 100 + rgb(b)[i] * (1 - pct / 100)));
/* ---------- servers ---------- */
function start(root, port, dataDir, label, probe = '/admin/login') {
  const server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: root, env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir, SITE_URL: `http://localhost:${port}`, AUTH_SECRET: 'synthetic-design-auth-' + 's'.repeat(40), AGENT_API_TOKEN: '', PUBLISH_TOKEN: '', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(`[${label}] ${d}`)); server.stderr.on('data', (d) => logs.push(`[${label}] ${d}`));
  servers.push(server);
  server.ready = (async () => {
    let up = false;
    for (let i = 0; i < 100 && !up; i++) { try { await fetch(`http://localhost:${port}${probe}`); up = true; } catch { await delay(100); } }
    // The first search on a new process can answer "not ready" while the index is checked: wait for it, so /search/ is stable.
    for (let i = 0; up && probe === '/admin/login' && i < 100; i++) { if ((await (await fetch(`http://localhost:${port}/api/search?q=sample`)).json().catch(() => ({}))).ok) break; await delay(100); }
    return up;
  })();
  return server;
}
const stop = async (s) => { if (s.exitCode !== null || s.signalCode !== null) return; const gone = new Promise((r) => s.once('exit', r)); s.kill(); await gone; };

/* ---------- synthetic site ---------- */
const DAY = 86400000, now = Date.now(), day = (n) => new Date(now - n * DAY).toISOString().slice(0, 10);
const sessions = {};
/** A made-up picture drawn in the browser: hills and a simple building, or a text flyer. */
async function picture(page, seed, flyer) {
  const url = await page.evaluate(({ seed, flyer }) => {
    const c = document.createElement('canvas'); c.width = flyer ? 900 : 1600; c.height = flyer ? 1200 : 1000; const x = c.getContext('2d');
    if (flyer) {
      x.fillStyle = '#f4efe6'; x.fillRect(0, 0, 900, 1200); x.fillStyle = seed % 2 ? '#35506b' : '#7a4a3a'; x.fillRect(60, 60, 780, 420);
      x.fillStyle = '#fff'; x.font = 'bold 84px Georgia'; x.textAlign = 'center'; x.fillText(seed % 2 ? 'Community' : 'Fall', 450, 250); x.fillText(seed % 2 ? 'Supper' : 'Work Day', 450, 350);
      x.fillStyle = '#2b2b2b'; x.font = '48px Georgia'; ['Sample Fellowship Hall', 'Saturday at 5:30 p.m.', 'Everyone is welcome', 'A synthetic flyer'].forEach((t, i) => x.fillText(t, 450, 620 + i * 110));
    } else {
      const sky = [['#a9c7dd', '#dce7ea'], ['#c9d3d9', '#eee8da'], ['#9fbfd6', '#e9dccb']][seed % 3];
      x.fillStyle = sky[0]; x.fillRect(0, 0, 1600, 1000); x.fillStyle = sky[1]; x.fillRect(0, 380, 1600, 240);
      for (let i = 0; i < 3; i++) { x.fillStyle = ['#8a9b6e', '#70825a', '#5a6b4a'][i]; x.beginPath(); x.ellipse((seed * 263 + i * 611) % 1600, 760 + i * 110, 900, 250, 0, 0, 7); x.fill(); }
      const bx = 300 + (seed * 173) % 700; x.fillStyle = '#e8e2d6'; x.fillRect(bx, 470, 380, 250); x.fillStyle = seed % 2 ? '#8c4f3c' : '#4a5563'; x.beginPath(); x.moveTo(bx - 40, 480); x.lineTo(bx + 190, 330); x.lineTo(bx + 420, 480); x.fill();
      x.fillStyle = '#3d4a57'; for (let i = 0; i < 4; i++) x.fillRect(bx + 40 + i * 85, 540, 45, 90);
      for (let i = 0; i < 7; i++) { const px = bx - 160 + i * 110; x.fillStyle = ['#b3563f', '#31567a', '#d9b45a', '#4f6f52'][(i + seed) % 4]; x.fillRect(px, 760, 44, 110); x.fillStyle = '#c99a7c'; x.beginPath(); x.arc(px + 22, 735, 26, 0, 7); x.fill(); }
    }
    return c.toDataURL('image/png');
  }, { seed, flyer });
  return Buffer.from(url.split(',')[1], 'base64');
}

async function seed(page) {
  db = openDatabase(DATA); runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  const run = (sql, ...v) => db.prepare(sql).run(...v);
  run('INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?)', 'git_adopted_at', String(now), now);
  for (const [key, role, access] of [['admin', 'admin', 'full'], ['editor', 'editor', 'full'], ['contributor', 'editor', 'contributor']]) {
    const id = Number(run("INSERT INTO users(email,name,role,access,status,created_at,updated_at) VALUES(?,?,?,?,'active',?,?)", `${key}@synthetic.invalid`, `Synthetic ${key}`, role, access, now, now).lastInsertRowid);
    const token = randomBytes(32).toString('base64url');
    run('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)', sha(token), id, now, now, now + 3 * 3600000);
    sessions[key] = { id, token };
  }
  const author = Number(run("INSERT INTO authors(slug,name,title,bio,visible,created_at,updated_at) VALUES('sample-writer','Sample Writer','Volunteer correspondent','A made-up biography for testing the author block.',1,?,?)", now, now).lastInsertRowid);
  run("INSERT INTO newsletter_issues(number,date,title,created_at,updated_at) VALUES(2,?,'A second sample issue',?,?)", day(3), now, now);
  run("INSERT INTO newsletter_issues(number,date,title,headline,editor_note,created_at,updated_at) VALUES(1,?,'A sample issue','Sample headline for the issue','A made-up note from the editor.',?,?)", day(10), now, now);
  let n = 0;
  const add = async ({ slug, title, section, area = '', age, photo = true, flyer, announcement = null, extra = [], featured = 0, keyPoints = [], issue = null, design = null, body }) => {
    n++;
    let image = null, bytes, rel;
    if (photo || flyer) { bytes = await picture(page, n, flyer); rel = `stories/${slug}/${sha(bytes)}.png`; fs.mkdirSync(path.dirname(path.join(DATA, 'media', rel)), { recursive: true }); fs.writeFileSync(path.join(DATA, 'media', rel), bytes); image = `/media/${rel}`; }
    const id = Number(run(`INSERT INTO stories(slug,title,dek,section,area,author,author_title,church,date,body,image,image_alt,featured,draft,status,source,published_at,updated_at,announcement,additional_sections,key_points,newsletter_issue,author_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,0,'live','editor',?,?,?,?,?,?,?)`, slug, title, 'A made-up summary of this sample story, long enough to wrap onto a second line.', section, area, n % 4 ? 'Synthetic Author' : 'Sample Writer', 'Correspondent', 'Synthetic Church', day(age),
    body ?? 'A made-up opening paragraph with a [sample link](https://example.org/) in it.\n\n## A sample subheading\n\nAnother made-up paragraph.\n\n> A made-up quotation for the styling.\n\nThe end of the sample story.', image, image ? 'A made-up photograph.' : null, featured, now - age * DAY, now,
    announcement && JSON.stringify(announcement), JSON.stringify(extra), JSON.stringify(keyPoints), issue, n % 4 ? null : author).lastInsertRowid);
    if (image) run('INSERT INTO story_photos(story_id,position,kind,path,alt,caption,sha256,bytes) VALUES(?,?,?,?,?,?,?,?)', id, 0, 'lead', rel, 'A made-up photograph.', 'A made-up caption.', sha(bytes), bytes.length);
    if (design) run('UPDATE stories SET story_design=?, drop_cap=1, rev=rev+1 WHERE id=?', design, id);
  };
  await add({ slug: 'sample-panel', title: 'A sample featured story about a community garden', section: 'features', age: 1, featured: 1, issue: 1 });
  await add({ slug: 'sample-story', title: 'Sample church members paint the fellowship hall together', section: 'news', area: 'churches', age: 2, extra: ['youth'], keyPoints: ['A made-up first point.', 'A made-up second point.'], issue: 1 });
  await add({ slug: 'sample-announcement', title: 'Sample announcement about the fall work day', section: 'news', area: 'conference', age: 3, flyer: true, photo: false, announcement: { kind: 'announcement', links: [{ label: 'Sample sign-up', url: 'https://example.org/' }], videoUrl: 'https://youtu.be/aaaaaaaaaaa' } });
  await add({ slug: 'sample-event', title: 'Sample community supper', section: 'youth', area: 'pathfinders', age: 0, flyer: true, photo: false, announcement: { kind: 'event', eventDate: day(-9), location: 'Sample Fellowship Hall', links: [] } });
  await add({ slug: 'sample-feature', title: 'A sample long feature', section: 'features', age: 4, design: 'feature' });
  await add({ slug: 'sample-kids', title: 'Sample children plant a row of bulbs', section: 'kids', age: 5, issue: 1 });
  await add({ slug: 'sample-youth', title: 'Sample youth group serves breakfast', section: 'youth', area: 'youth', age: 6, issue: 2 });
  await add({ slug: 'sample-no-photo', title: 'A sample story without a photo', section: 'kids', age: 7, photo: false });
  await add({ slug: 'sample-schools', title: 'Sample school holds a reading week', section: 'news', area: 'schools', age: 8 });
  await add({ slug: 'sample-camp', title: 'Sample camp opens its trails', section: 'news', area: 'camp', age: 9 });
  for (let i = 0; i < 22; i++) await add({ slug: `sample-news-${i}`, title: `Sample news item number ${i + 1}`, section: 'news', area: 'churches', age: 10 + i, photo: i % 3 === 0 });
  const church = Number(run("INSERT INTO churches(slug,name,type,city,state,website,visible,created_at,updated_at) VALUES('synthetic-church','Synthetic Church','church','Sample Town','IA','https://example.org/',1,?,?)", now, now).lastInsertRowid);
  run("UPDATE stories SET church_id=?, rev=rev+1 WHERE slug IN ('sample-story','sample-event','sample-kids','sample-youth')", church);
  const coverBytes = await picture(page, 40, true), cover = `issues/1/${sha(coverBytes)}.png`;
  fs.mkdirSync(path.join(DATA, 'media/issues/1'), { recursive: true }); fs.writeFileSync(path.join(DATA, 'media', cover), coverBytes);
  run("UPDATE newsletter_issues SET cover_file=?, cover_alt='A made-up cover.', cover_credit='Synthetic', cover_story='sample-story' WHERE number=1", cover);
  // A carousel, so its bordered buttons are on a page.
  const more = [];
  for (const seedNo of [41, 42]) { const bytes = await picture(page, seedNo, false), rel = `stories/sample-kids/${sha(bytes)}.png`; fs.writeFileSync(path.join(DATA, 'media', rel), bytes); more.push({ rel, bytes }); }
  const kids = db.prepare("SELECT id FROM stories WHERE slug='sample-kids'").get().id;
  more.forEach((m, i) => run("INSERT INTO story_photos(story_id,position,kind,path,alt,sha256,bytes) VALUES(?,?,'gallery',?,'A made-up photograph.',?,?)", kids, i + 1, m.rel, sha(m.bytes), m.bytes.length));
  run("UPDATE stories SET photos=?, photo_alts=?, photo_layout='carousel', rev=rev+1 WHERE id=?", JSON.stringify(more.map((m) => `/media/${m.rel}`)), JSON.stringify(more.map(() => 'A made-up photograph.')), kids);
  await add({ slug: 'sample-old', title: 'A sample story from the archive', section: 'features', age: 200 });
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
}

const PAGES = ['/', '/news/', '/news/churches/', '/features/', '/youth/', '/kids/', '/announcements/', '/issues/', '/issues/1/', '/authors/sample-writer/', '/churches/', '/churches/synthetic-church/', '/stories/sample-kids/',
  '/stories/sample-story/', '/stories/sample-announcement/', '/stories/sample-event/', '/stories/sample-feature/', '/submit/', '/submit/thanks/', '/search/?q=sample', '/confirm/?t=synthetic', '/no-such-page/'];
const PRERENDERED = { '/submit/': 'submit/index.html', '/submit/thanks/': 'submit/thanks/index.html', '/search/': 'search/index.html', '/confirm/': 'confirm/index.html', '/404.html': '404.html' };

/* ---------- what the browser paints ---------- */
// Every visible text and icon with the color behind it, plus the non-text marks that carry a state, for `only` elements
// (a forced hover, focus or press) or the whole page. Runs in the page.
function audit({ state }) {
  const parse = (s) => {
    let m = /^rgba?\(([^)]+)\)$/.exec(s); if (m) { const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; }
    m = /^color\(srgb ([^)]+)\)$/.exec(s); if (m) { const p = m[1].split(/[\s/]+/).filter(Boolean).map(Number); return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1]; }
    return null;
  };
  const over = (top, under) => { const a = top[3]; return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1); };
  const lum = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const cr = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const fill = (el) => { const b = getComputedStyle(el, '::before'); return b.content !== 'none' && b.position === 'absolute' && b.zIndex === '-1' && b.transform === 'none' && b.top === '0px' && b.left === '0px' ? parse(b.backgroundColor) : null; };
  const background = (el) => {
    const layers = [];
    for (let a = el; a; a = a.parentElement) {
      for (const c of [fill(a), parse(getComputedStyle(a).backgroundColor)]) { if (c && c[3] > 0) layers.push(c); }
      if (layers.at(-1)?.[3] === 1) break;
    }
    return layers.reduceRight((under, top) => over(top, under), [255, 255, 255, 1]);
  };
  const shown = (el) => {
    const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false;
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    for (let a = el; a; a = a.parentElement) { const s = getComputedStyle(a); if (a.classList.contains('sr-only') || a.classList.contains('skip') || s.clip === 'rect(0px, 0px, 0px, 0px)') return false; }
    return true;
  };
  const opacity = (el) => { let o = 1; for (let a = el; a; a = a.parentElement) o *= Number(getComputedStyle(a).opacity); return o; };
  const key = (el) => { const parts = []; for (let a = el; a && a !== document.documentElement; a = a.parentElement) parts.unshift(`${a.tagName.toLowerCase()}${a.parentElement ? `:${[...a.parentElement.children].indexOf(a)}` : ''}`); return parts.join('>'); };
  const out = [];
  const add = (el, kind, fg, bg, min) => { if (!fg) return; const o = opacity(el); const c = over([fg[0], fg[1], fg[2], fg[3] * o], bg); out.push({ key: `${key(el)}|${kind}`, kind, min, value: cr(c, bg), what: `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} in .${el.parentElement?.closest('[class]')?.classList[0] ?? ''} "${(el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40)}" ${c.slice(0, 3).map(Math.round)} on ${bg.slice(0, 3).map(Math.round)}` }); };
  const interactive = 'a[href], button, summary, input:not([type=hidden]), select, textarea, [tabindex]';
  const all = [...document.querySelectorAll('body *')];
  const targets = state ? all.filter((el) => el.matches(interactive) || el.closest(interactive)) : all;
  for (const el of targets) {
    if (!shown(el)) continue;
    const s = getComputedStyle(el);
    if ([...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim().length > 1)) {
      const big = parseFloat(s.fontSize) >= 24 || (parseFloat(s.fontSize) >= 18.66 && Number(s.fontWeight) >= 700);
      add(el, 'text', parse(s.color), background(el), big ? 3 : 4.5);
    }
    if (el.tagName.toLowerCase() === 'svg' && el.closest(interactive)) add(el, 'icon', parse(s.color), background(el), 3);
    if (el.matches('input:not([type=checkbox]):not([type=radio]):not([type=file]), textarea, select')) add(el, 'field text', parse(s.color), background(el), 4.5);
    const behind = () => background(el.parentElement);
    // A control's resting border, where the border is what shows it is one (a filled control, 3:1 against its
    // surroundings, needs none; whole-card and picture links are not controls; disabled ones are exempt).
    if (!state && el.matches('input:not([type=checkbox]):not([type=radio]):not([type=file]), textarea, select, button, summary, a[href], label:has(input)') && !el.matches('.card, .featured-link, .issue-thumb, :disabled, [aria-disabled=true]')) {
      const boxed = ['Top', 'Right', 'Bottom', 'Left'].every((d) => parseFloat(s[`border${d}Width`]) >= 1 && s[`border${d}Style`] === 'solid');
      const line = boxed && parse(s.borderTopColor);
      if (line && line[3] > 0) {
        const own = background(el), around = behind();
        if (cr(own, around) < 3 && cr(over(line, own), own) >= 1.05) add(el, 'control border', line, cr(over(line, own), own) < cr(over(line, around), around) ? own : around, 3);
      }
    }
    if (el.matches('[aria-current], [aria-pressed=true]')) {
      if (el.matches('.chip, .pager-num, .board-filters button, .spotlight-choices button')) add(el, 'selected fill', parse(s.backgroundColor), behind(), 3);
      if (parseFloat(s.borderBottomWidth) >= 2 && s.borderBottomStyle !== 'none' && el.closest('.section-nav-row')) add(el, 'selected underline', parse(s.borderBottomColor), behind(), 3);
    }
    if (el.matches('.type-choice label:has(input:checked)')) add(el, 'selected border', parse(s.borderTopColor), behind(), 3);
    if (state === 'focus') {
      const outline = () => s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 && add(el, 'focus outline', parse(s.outlineColor), parseFloat(s.outlineOffset) < 0 ? background(el) : behind(), 3);
      outline();
      // A text field also changes its border on focus: the stronger of the two is its indicator.
      if (el.matches('input:not([type=checkbox]):not([type=radio]), textarea, select')) {
        const n = out.length; add(el, 'focused field border', parse(s.borderTopColor), behind(), 3);
        const mine = out.slice(n - 1).filter((h) => h.key.startsWith(`${key(el)}|focus`));
        if (mine.length === 2) out.splice(out.indexOf(mine[0].value < mine[1].value ? mine[0] : mine[1]), 1);
      }
    }
    if (state && el.matches('.card, .featured-link')) { const b = getComputedStyle(el, '::after'); if (b.content !== 'none' && b.transform === 'none') add(el, 'card bar', parse(b.backgroundColor), b.bottom === '0px' ? background(el) : behind(), 3); }
    if (state === 'hover' && el.matches('.section-nav-row .nav a')) { const b = getComputedStyle(el, '::after'); if (b.content !== 'none' && b.transform === 'none') add(el, 'menu underline', parse(b.backgroundColor), behind(), 3); }
  }
  return out;
}
const FORCE = { rest: [], hover: ['hover'], focus: ['focus', 'focus-visible'], pressed: ['hover', 'active'] };
/** Run the audit in one forced state on every interactive element. */
async function audited(page, cdp, state) {
  const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
  const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'a[href], button, summary, input:not([type=hidden]), select, textarea, [tabindex]' });
  for (const nodeId of nodeIds) await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: FORCE[state] });
  const out = await page.evaluate(audit, { state: state === 'rest' ? null : state });
  for (const nodeId of nodeIds) await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
  return out;
}
async function context(options = {}, role) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block', ...options });
  // Only this computer answers: a request anywhere else is aborted (and counted where the test looks).
  await ctx.route((url) => !url.hostname.startsWith('localhost'), (route) => route.abort());
  if (role) await ctx.setExtraHTTPHeaders({ Cookie: `__Host-imc_session=${sessions[role].token}` });
  return ctx;
}
async function shot(page, file) {
  await page.evaluate(async () => { for (const i of document.images) i.loading = 'eager'; await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); await document.fonts.ready; });
  return page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide', ...(file ? { path: file } : {}) });
}
const get = async (url, role, extra = {}, base = BASE) => { const res = await fetch(base + url, { redirect: 'manual', headers: { ...(role ? { Cookie: `__Host-imc_session=${sessions[role].token}`, Origin: base } : {}), ...extra } }); return { status: res.status, text: await res.text(), headers: res.headers }; };
const post = async (url, fields, role = 'admin', base = BASE) => { const res = await fetch(base + url, { method: 'POST', redirect: 'manual', headers: { ...(role ? { Cookie: `__Host-imc_session=${sessions[role].token}` } : {}), Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields) }); return { status: res.status, text: await res.text(), headers: res.headers }; };
const row = () => db.prepare('SELECT * FROM site_appearance WHERE id=1').get() ?? { version: 0, theme: 'current', section_accents: 0, design: '' };
/** The form fields of a whole design, as the settings screen posts them. */
const fields = (design, extra = {}) => ({ version: String(row().version), theme: 'current', design_present: '1', ...Object.fromEntries(DESIGN_FIELDS.map((f) => [`sd_${f.key}`, design[f.key] ?? ''])), ...extra });
const save = async (design, extra = {}) => { const r = await post('/admin/appearance', fields(design, extra)); assert.equal(r.status, 200, `save: ${r.status} ${r.text.slice(0, 200)}`); return r; };
const htmlTag = (html) => /<html\b[^>]*>/i.exec(html)?.[0] ?? '';
const normalize = (s) => s.replace(/\/_astro\/[^"'?]+?\.css/g, '/_astro/style.css').replace(/\/_astro\/([^"'?]+?)\.[\w-]{8}\.js/g, '/_astro/$1.js').replaceAll(OLD, BASE).replace(/"generated": "[^"]+"/, '"generated": ""');
const audits = () => db.prepare("SELECT detail FROM audit_log WHERE action='appearance.update' ORDER BY id").all().map((r) => r.detail);
const setAttrs = (page, attrs) => page.evaluate((attrs) => {
  const h = document.documentElement;
  for (const a of [...h.attributes]) if (a.name.startsWith('data-sd') || a.name === 'data-theme' || a.name === 'data-section-accents') h.removeAttribute(a.name);
  for (const [k, v] of Object.entries(attrs)) h.setAttribute(k, v);
}, attrs);
const MAIN = { home: '/', story: '/stories/sample-story/', section: '/news/' };

/** A built checkout from before this issue (BASE_ROOT, or where this branch left origin/main, exported and built), or
    null when that already has the design choices, as after the merge: the comparisons are then skipped, and say so. */
function baseBuild() {
  if (process.env.BASE_ROOT) return fs.existsSync(path.join(process.env.BASE_ROOT, 'src/lib/site-design.ts')) ? null : process.env.BASE_ROOT;
  const ref = process.env.BASE_REF || execFileSync('git', ['merge-base', 'HEAD', 'origin/main'], { cwd: ROOT }).toString().trim();
  if (execFileSync('git', ['ls-tree', '-r', '--name-only', ref, 'src/lib'], { cwd: ROOT }).toString().includes('src/lib/site-design.ts')) return null;
  const dir = path.join(scratch, 'base'); fs.mkdirSync(dir);
  execFileSync('sh', ['-c', 'git archive "$1" -o "$2/base.tar" && tar -x -f "$2/base.tar" -C "$2"', 'sh', ref, dir], { cwd: ROOT, stdio: 'ignore' });
  let modules = ROOT; while (!fs.existsSync(path.join(modules, 'node_modules/astro')) && path.dirname(modules) !== modules) modules = path.dirname(modules);
  fs.symlinkSync(path.join(modules, 'node_modules'), path.join(dir, 'node_modules'));
  execFileSync(process.execPath, [path.join(modules, 'node_modules/astro/bin/astro.mjs'), 'build'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

/* Words drawn over other words, words cut off, and sideways scrolling. */
const layoutFaults = () => {
  const faults = [];
  if (document.documentElement.scrollWidth > window.innerWidth + 1) faults.push(`scrolls sideways: ${document.documentElement.scrollWidth} > ${window.innerWidth}`);
  const visible = (el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !el.closest('.sr-only, .skip, dialog, [inert], .mobile-nav, .spotlight-track, .photos-track, .ds-canvas');
  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!n.textContent.trim() || !visible(el)) continue;
    const range = document.createRange(); range.selectNodeContents(n);
    for (const r of range.getClientRects()) if (r.width > 2 && r.height > 4) texts.push({ el, r, words: n.textContent.trim().slice(0, 30) });
  }
  for (const t of texts) {
    if (t.r.left < -1 || t.r.right > document.documentElement.clientWidth + 1) faults.push(`outside the page: "${t.words}"`);
    for (let a = t.el; a && a !== document.body; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX === 'visible' || s.textOverflow === 'ellipsis' || s.webkitLineClamp !== 'none') continue;
      const box = a.getBoundingClientRect();
      if (t.r.right > box.right + 2 || t.r.left < box.left - 2) faults.push(`cut at the side: "${t.words}"`);
    }
  }
  // Glyph boxes are taller than the line, so only a real overlap (both ways) counts.
  for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
    const a = texts[i], b = texts[j];
    if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el) || a.el.parentElement === b.el.parentElement && getComputedStyle(a.el).display === 'inline') continue;
    const x = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), y = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
    if (x > 3 && y > Math.min(a.r.height, b.r.height) * 0.45) faults.push(`overlap: "${a.words}" and "${b.words}"`);
  }
  return [...new Set(faults)];
};

try {
  /* ===== the rules ===== */
  check('today’s look is nothing: no attribute, no stylesheet, no stamp', JSON.stringify(designAttrs({})) === '{}' && JSON.stringify(designAttrs(undefined)) === '{}' && !designStylesheets({}).length && designHead('<head></head>', {}) === '<head></head>' && JSON.stringify(appearanceAttrs({ theme: 'current', sectionAccents: false })) === '{}' && stampHtml('<html lang="en">', { theme: 'current', sectionAccents: false, design: {} }) === null && designJson({}, {}) === '' && setOf({}) === 'today');
  check('every choice has today’s look as one option, and each option a plain name', DESIGN_FIELDS.every((f) => f.options.some(([v]) => v === '') && f.options.length > 2 && f.options.every(([, words]) => words)));
  check('saving refuses anything that is not offered', ['neon', 'Lined', 'lined ', '__proto__', 'constructor', 3, {}].every((v) => { try { normalizeDesign({ card: v }); return false; } catch { return true; } }) && normalizeDesign({ card: 'lined', header: '' }).card === 'lined');
  const newer = readDesign('{"card":"glass","headFont":"lora","shimmer":"on"}');
  check('reading: unknown values and unknown choices read as today’s look and are remembered', JSON.stringify(newer.design) === '{"headFont":"lora"}' && Object.keys(newer.unknown).join() === 'card,shimmer' && JSON.stringify(readDesign('not json').design) === '{}' && JSON.stringify(readDesign('[1]').design) === '{}' && JSON.stringify(readDesign(null).design) === '{}');
  check('saving keeps what it does not know, unless another choice is made there or it is removed', JSON.parse(designJson({}, newer.unknown)).card === 'glass' && JSON.parse(designJson({ card: 'boxed' }, newer.unknown)).card === 'boxed' && JSON.parse(designJson({ card: 'boxed' }, newer.unknown)).shimmer === 'on' && designJson({}, newer.unknown, true) === '');
  check('eight style sets, each made of offered choices, all different, none of them today’s look', STYLE_SETS.length === 8 && new Set(STYLE_SETS.map((s) => s.label)).size === 8 && STYLE_SETS.every((s) => { try { return JSON.stringify(Object.keys(normalizeDesign(s.design)).sort()) === JSON.stringify(Object.keys(s.design).sort()) && setOf(s.design) === s.key; } catch { return false; } }));
  check(`${HEAD_FONTS.length} headline fonts in serif, sans, slab, display and handwriting; ${TEXT_FONTS.length} text fonts, no display or handwriting`, HEAD_FONTS.length >= 20 && TEXT_FONTS.length >= 12 && ['serif', 'sans', 'slab', 'display', 'handwriting'].every((k) => HEAD_FONTS.some((f) => f.kind === k)) && TEXT_FONTS.every((f) => f.kind === 'serif' || f.kind === 'sans'));
  check('the stylesheet address changes when the stylesheet does', sha(read('public/site-design/site-design.css')).startsWith(DESIGN_CSS_VERSION), `set DESIGN_CSS_VERSION to ${sha(read('public/site-design/site-design.css')).slice(0, 8)}`);
  check('a built page gets the stylesheets before </head>; with a chosen font the Google links go', (() => {
    const page = '<html lang="en"><head><link rel="preconnect" href="https://fonts.googleapis.com">\n<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n<link href="https://fonts.googleapis.com/css2?family=X" rel="stylesheet"></head>';
    const style = designHead(page, { card: 'lined' }), font = designHead(page, { textFont: 'lato' });
    return style.includes('fonts.googleapis') && style.includes('/site-design/site-design.css') && !style.includes('/fonts/') && !/fonts\.g/.test(font) && ['today.css', 'lato/text.css'].every((f) => font.includes(f)) && ownFonts({ headFont: 'lora' }) && !ownFonts({ card: 'lined' });
  })());

  /* ===== the font files ===== */
  const FONTS = 'public/site-design/fonts';
  const faces = (file) => read(file).split('@font-face').slice(1).map((b) => ({ family: /font-family:'([^']+)'/.exec(b)?.[1], style: /font-style:(\w+)/.exec(b)?.[1], weight: /font-weight:(\d+)/.exec(b)?.[1], url: /url\(([^)]+)\)/.exec(b)?.[1], swap: b.includes('font-display:swap'), ext: b.includes('U+100'), adjust: b.includes('size-adjust') }));
  const bad = [];
  for (const [list, file] of [[HEAD_FONTS, 'head.css'], [TEXT_FONTS, 'text.css']]) for (const f of list) {
    const all = faces(`${FONTS}/${f.key}/${file}`), web = all.filter((x) => x.url), name = `sd-${f.key}`;
    if (!web.length || web.some((x) => !x.swap || !x.url.startsWith('../files/') || !fs.existsSync(path.join(ROOT, FONTS, f.key, x.url)))) bad.push(`${f.key} ${file}: a face without swap or its file`);
    if (!web.some((x) => x.url.includes('-latin-ext-')) || !web.some((x) => x.url.includes('-latin-4'))) bad.push(`${f.key}: not latin and latin extended`);
    if (file === 'text.css' && ![['normal', '400'], ['italic', '400'], ['normal', '700']].every(([s, w]) => web.some((x) => x.style === s && x.weight === w))) bad.push(`${f.key}: no regular, italic and bold`);
    if (!all.some((x) => x.family === `${name}-fb` && x.adjust && !x.url)) bad.push(`${f.key}: no sized local fallback`);
    if (!fs.existsSync(path.join(ROOT, FONTS, 'licenses', `${f.key}.txt`))) bad.push(`${f.key}: no license`);
  }
  check('every offered font has its files, font-display: swap, Latin and Latin Extended, a sized fallback and its license; text fonts have regular, italic and bold', !bad.length, bad.join('; '));
  const everyCss = [...fs.readdirSync(path.join(ROOT, 'public/site-design'), { recursive: true })].map(String).filter((f) => f.endsWith('.css'));
  check(`none of the ${everyCss.length} design stylesheets names another computer`, everyCss.every((f) => !/https?:\/\/(?!www\.w3\.org)|url\(\s*['"]?\/\//.test(read(`public/site-design/${f}`))) && everyCss.every((f) => !/(linear|radial|conic)-gradient/.test(read(`public/site-design/${f}`))));
  check('every license is the SIL Open Font License', fs.readdirSync(path.join(ROOT, FONTS, 'licenses')).every((f) => /Open Font License/i.test(read(`${FONTS}/licenses/${f}`))));

  /* ===== servers ===== */
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT || ROOT, 'package.json'));
  const { chromium } = require('playwright');
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  const drawing = await (await browser.newContext()).newPage();
  const baseRoot = baseBuild();
  if (!baseRoot) console.log('SKIPPED: the unchanged-page checks, because the comparison build already has the design choices (set BASE_REF or BASE_ROOT).');

  /* ===== today's look is byte for byte what it was ===== */
  // The dashboard's own stylesheets may change (the settings screen did); what a public page links may not.
  const styles = (root) => { const dir = path.join(root, 'dist/client'); const linked = new Set(Object.values(PRERENDERED).flatMap((f) => [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/href="(\/_astro\/[^"]+\.css)"/g)].map((m) => m[1]))); return [...linked].map((f) => `${sha(fs.readFileSync(path.join(dir, f)))} ${fs.statSync(path.join(dir, f)).size}`).sort().join('\n'); };
  if (baseRoot) {
  check('the compiled stylesheets public pages link are byte for byte those of before (and every public page below links the same ones)', !!styles(ROOT) && styles(baseRoot) === styles(ROOT), `before:\n${styles(baseRoot)}\nnow:\n${styles(ROOT)}`);
  check('the built (prerendered) pages are those of before, apart from script file names', Object.values(PRERENDERED).every((f) => normalize(fs.readFileSync(path.join(baseRoot, 'dist/client', f), 'utf8')) === normalize(fs.readFileSync(path.join(ROOT, 'dist/client', f), 'utf8'))), Object.values(PRERENDERED).filter((f) => normalize(fs.readFileSync(path.join(baseRoot, 'dist/client', f), 'utf8')) !== normalize(fs.readFileSync(path.join(ROOT, 'dist/client', f), 'utf8'))).join());
  }

  await seed(drawing);
  db.close();
  const OLD_DATA = path.join(scratch, 'old-data'); fs.cpSync(DATA, OLD_DATA, { recursive: true });
  db = openDatabase(DATA);
  let server = start(ROOT, PORT, DATA, 'new'); check('this build starts', await server.ready);
  let old; if (baseRoot) { old = start(baseRoot, PORT + 1, OLD_DATA, 'base'); check('the earlier build starts', await old.ready); }
  const feeds = ['/rss.xml', '/stories.json', '/api/navigation'];
  const identity = async (label) => {
    if (!baseRoot) return;
    const differ = [];
    for (const url of [...PAGES, ...feeds]) {
      const u = url.replace(/\?.*/, ''), a = await get(u, null, {}, OLD), b = await get(u);
      if (a.status !== b.status || normalize(a.text) !== normalize(b.text)) { let i = 0; const x = normalize(a.text), y = normalize(b.text); while (i < x.length && x[i] === y[i]) i++; differ.push(`${url} (${a.status}/${b.status}, ${a.text.length}/${b.text.length}) at ${i}: ${x.slice(i - 60, i + 60)} | ${y.slice(i - 60, i + 60)}`); }
    }
    for (const url of PAGES) for (const [, href] of (await get(url.replace(/\?.*/, ''))).text.matchAll(/href="(\/_astro\/[^"]+\.css)"/g)) { const a = await get(href, null, {}, OLD), b = await get(href); if (a.status !== 200 || a.text !== b.text) differ.push(`${url}: stylesheet ${href} differs`); }
    check(`${label}: the HTML, stylesheets and feeds of ${PAGES.length + feeds.length} public addresses are the same as before`, !differ.length, differ.join('\n     '));
  };
  await identity('nothing saved');
  {
    const requested = [];
    const ctx = await context(); const p = await ctx.newPage(); p.on('request', (r) => requested.push(r.url()));
    for (const url of Object.values(MAIN)) await p.goto(BASE + url, { waitUntil: 'networkidle' });
    check('today’s look asks for nothing of the design: only the Google fonts, as before', !requested.some((u) => u.includes('/site-design/')) && requested.some((u) => u.includes('fonts.googleapis.com')));
    await ctx.close();
  }
  for (const [url, o] of baseRoot ? [[BASE, DATA], [OLD, OLD_DATA]] : [[BASE, DATA]]) assert.equal((await post('/admin/appearance', { version: '0', theme: 'wheat', section_accents: 'on' }, 'admin', url)).status, 200);
  await identity('a theme saved before (wheat with accents)');
  check('a theme saved by the older kind of form leaves the choices empty', row().design === '' && row().theme === 'wheat');
  if (old) await stop(old);

  /* ===== saving ===== */
  let page = await get('/admin/appearance', 'admin');
  check('the appearance page offers the fonts, the styles, eight style sets and the way back', page.status === 200 && DESIGN_FIELDS.every((f) => page.text.includes(`name="sd_${f.key}"`)) && STYLE_SETS.every((s) => page.text.includes(`value="${s.key}"`)) && page.text.includes('value="today"') && page.text.includes('name="page_user"'));
  const before = { version: row().version, audit: audits().length };
  const set = await post('/admin/appearance', fields({}, { set: 'bold', theme: 'wheat' }));
  check('a style set fills in the form and saves nothing', set.status === 200 && set.text.includes('It is not saved yet') && /value="archivo" selected/.test(set.text) && row().version === before.version && !row().design && audits().length === before.audit);
  const bold = STYLE_SETS.find((s) => s.key === 'bold').design;
  await save(bold, { theme: 'wheat', section_accents: 'on' });
  check('saving stores only what differs, bumps the version, and records the names of the changes', JSON.stringify(readDesign(row().design).design) === JSON.stringify(normalizeDesign(bold)) && row().version === before.version + 1 && JSON.stringify(JSON.parse(audits().at(-1)).design.sort()) === JSON.stringify(Object.keys(bold).sort()) && !audits().at(-1).includes('archivo'));
  check('the same choices again change nothing', (await save(bold, { theme: 'wheat', section_accents: 'on' })).text.includes('No changes to save.') && row().version === before.version + 1 && audits().length === before.audit + 1);
  const stale = await post('/admin/appearance', fields({ headFont: 'lora' }, { version: '0', theme: 'brick' }));
  check('a stale version is 409, keeps the choices on screen and saves nothing', stale.status === 409 && stale.text.includes('Someone else changed') && /value="lora" selected/.test(stale.text) && stale.text.includes(`name="version" value="${row().version}"`) && row().theme === 'wheat' && readDesign(row().design).design.headFont === 'archivo');
  const other = await post('/admin/appearance', fields({ headFont: 'lora' }, { page_user: String(sessions.editor.id) }));
  check('another person signed in on a shared computer saves nothing', other.status === 409 && readDesign(row().design).design.headFont === 'archivo');
  const forged = await post('/admin/appearance', fields({ card: 'glass' }));
  check('a choice that is not offered is 400 and saves nothing', forged.status === 400 && row().version === before.version + 1);
  await post('/admin/appearance', { version: String(row().version), theme: 'cedar' });
  check('a form without the choices (an older tab) keeps them', row().theme === 'cedar' && readDesign(row().design).design.headFont === 'archivo');
  for (const role of ['editor', 'contributor']) check(`${role}: saving and previewing are refused`, (await post('/admin/appearance', fields({}), role)).status === 403 && (await post('/admin/appearance/preview', fields({}, { page: 'home' }), role)).status === 403);
  db.prepare("UPDATE site_appearance SET design=? WHERE id=1").run('{"card":"glass","shimmer":"on","headFont":"lora"}');
  page = await get('/admin/appearance', 'admin');
  check('a choice from a newer version is said on the screen, and the site shows today’s look for it', page.text.includes('this version does not know') && page.text.includes('Story cards') && page.text.includes('name="replace_unknown"') && htmlTag((await get('/features/')).text).includes('data-sd-head="lora"') && !htmlTag((await get('/features/')).text).includes('data-sd-card'));
  await save({ headFont: 'lora', corners: 'round' }, { theme: 'cedar' });
  check('saving beside it keeps it', JSON.parse(row().design).card === 'glass' && JSON.parse(row().design).shimmer === 'on' && JSON.parse(row().design).corners === 'round');
  await save({ headFont: 'lora' }, { theme: 'cedar', replace_unknown: 'on' });
  check('“Remove it” removes it', row().design === '{"headFont":"lora"}');

  /* ===== pages under a design, the built ones included ===== */
  await save(STYLE_SETS.find((s) => s.key === 'warm').design);
  for (const url of [...Object.values(MAIN), '/submit/', '/search/', '/confirm/?t=synthetic', '/no-such-page/', '/issues/1/', '/authors/sample-writer/', '/churches/synthetic-church/', '/announcements/']) {
    const r = await get(url);
    check(`${url}: the design is on the page, with only our own fonts`, htmlTag(r.text).includes('data-sd-head="fraunces"') && r.text.includes('/site-design/site-design.css') && r.text.includes('/site-design/fonts/fraunces/head.css') && r.text.includes('/site-design/fonts/nunito/text.css') && !/fonts\.(googleapis|gstatic)/.test(r.text), htmlTag(r.text));
  }
  check('the dashboard is not touched', !(await get('/admin', 'admin')).text.includes('data-sd-') && !(await get('/admin', 'admin')).text.includes('site-design.css'));
  check('the very next request after a save is rendered again', (await get('/kids/')).headers.get('x-page-cache') !== undefined && await (async () => { await get('/kids/'); await save({ card: 'lined' }); const r = await get('/kids/'); return htmlTag(r.text).includes('data-sd-card="lined"') && r.text.includes('fonts.googleapis'); })());

  /* ===== preview ===== */
  await save({});
  const state = () => JSON.stringify(['site_appearance', 'audit_log', 'stories', 'drafts', 'homepage_layout'].map((t) => db.prepare(`SELECT * FROM ${t}`).all()));
  const snapshot = state(), live = (await get('/')).text;
  const draft = fields(STYLE_SETS.find((s) => s.key === 'modern').design);
  for (const [name, extra, marker] of [['home page', { page: 'home' }, 'aria-label="Top stories"'], ['story', { page: 'story', story: 'sample-story' }, 'id="article-body"'], ['section page', { page: 'section', section: 'news' }, 'class="page-head"']]) {
    const r = await post('/admin/appearance/preview', { ...draft, ...extra });
    check(`preview of the ${name}: the real page in the staged look, never cached`, r.status === 200 && htmlTag(r.text).includes('data-sd-head="outfit"') && r.text.includes(marker) && r.text.includes('Preview: not saved.') && /noindex/.test(r.headers.get('x-robots-tag')) && r.headers.get('cache-control') === 'no-store', `${r.status} ${htmlTag(r.text)}`);
  }
  check('the previews wrote nothing and the public page is unchanged', state() === snapshot && (await get('/')).text === live);
  check('preview: an unknown choice is 400, an unknown section or story 404', (await post('/admin/appearance/preview', { ...draft, sd_card: 'glass', page: 'home' })).status === 400 && (await post('/admin/appearance/preview', { ...draft, page: 'section', section: 'nope' })).status === 404 && (await post('/admin/appearance/preview', { ...draft, page: 'story', story: 'nope' })).status === 404);

  /* ===== readable under every combination ===== */
  {
    const ctx = await context({ viewport: { width: 1280, height: 900 } }); const p = await ctx.newPage(); const cdp = await ctx.newCDPSession(p);
    await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
    await save({ card: 'lined' }); // the stylesheet is on the page; each combination is then set on <html>
    const values = (key) => DESIGN_FIELDS.find((f) => f.key === key).options.map(([v]) => v);
    const attrs = (theme, accents, design) => ({ ...(theme === 'current' ? {} : { 'data-theme': theme }), ...(accents ? { 'data-section-accents': 'on' } : {}), ...designAttrs(design) });
    let combos = 0, measured = 0; const low = new Map(); let lowest = { text: 99, other: 99 };
    const note = (hits, where) => { for (const h of hits) { measured++; const slot = h.min === 4.5 ? 'text' : 'other'; if (h.value < lowest[slot]) lowest[slot] = h.value; if (h.value < h.min - 0.005) low.set(`${h.kind}: ${h.what.replace(/".*?" /, '')}`, `${where} ${h.kind} ${h.value.toFixed(2)} of ${h.min}: ${h.what}`); } };
    const PICKS = [['/', 'home'], ['/news/', 'section'], ['/stories/sample-story/', 'story'], ['/submit/', 'submit']];
    for (const [url, name] of PICKS) {
      await p.goto(BASE + url, { waitUntil: 'networkidle' });
      // Every theme, with and without accents, every background and every card style (cards carry the labels).
      for (const theme of THEME_KEYS) for (const accents of [false, true]) for (const background of values('background')) for (const card of values('card')) {
        if (name === 'submit' && card) continue;
        const design = { background, card, titles: 'box', buttons: 'outline' };
        await setAttrs(p, attrs(theme, accents, design)); combos++;
        note(await p.evaluate(audit, { state: null }), `${name} ${theme}${accents ? '+accents' : ''} bg=${background || 'paper'} card=${card || 'today'}`);
      }
      // Every theme with every top of the page, section title, link style and divider, at rest, hovered, focused and pressed.
      for (const theme of THEME_KEYS) for (let i = 0; i < 5; i++) {
        const pick = (key) => values(key)[i % values(key).length];
        const design = { header: pick('header'), titles: pick('titles'), buttons: pick('buttons'), dividers: pick('dividers'), card: pick('card'), photoFrame: pick('photoFrame'), background: values('background')[i % 3] };
        await setAttrs(p, attrs(theme, i % 2 === 1, design)); combos++;
        for (const s of ['rest', 'hover', 'focus', 'pressed']) note(await audited(p, cdp, s), `${name} ${theme} ${s} header=${design.header || 'today'} titles=${design.titles || 'today'} buttons=${design.buttons || 'today'} card=${design.card || 'today'}`);
      }
    }
    check(`${combos} combinations of theme, accents, background, cards, top of page, titles and buttons on four pages (${measured} painted pieces): text 4.5:1 or more (lowest ${lowest.text.toFixed(2)}), controls, icons and focus 3:1 or more (lowest ${lowest.other.toFixed(2)})`, !low.size, [...low.values()].slice(0, 30).join('\n     '));
    await p.goto(BASE + '/', { waitUntil: 'networkidle' });
    await p.addStyleTag({ content: ':root:root[data-sd-bg] { --ink-3: #9aa6ad; }' }); await setAttrs(p, attrs('current', false, { background: 'white' }));
    check('self-check: the crawl notices a pale color', (await p.evaluate(audit, { state: null })).some((h) => h.value < h.min));
    await ctx.close();
  }

  /* ===== every style set, on a phone and a computer ===== */
  const SHOTS = process.env.SHOTS; if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const AXE = process.env.AXE_JS && fs.existsSync(process.env.AXE_JS) ? fs.readFileSync(process.env.AXE_JS, 'utf8') : null;
  const axe = async (p) => { await p.addScriptTag({ content: AXE }); return p.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`)); };
  const LOOKS = [{ key: 'today', design: {} }, ...STYLE_SETS];
  const baseline = new Map();
  for (const look of LOOKS) {
    await save(look.design);
    const faults = [], small = [], a11y = [], outside = [], wrong = [];
    const own = new Set([look.design.headFont, look.design.textFont, 'source-serif-4', 'source-sans-3'].filter(Boolean));
    for (const width of [390, 1280]) {
      const ctx = await context({ viewport: { width, height: width === 390 ? 844 : 900 } }); const p = await ctx.newPage();
      p.on('request', (r) => {
        const u = new URL(r.url());
        if (!u.hostname.startsWith('localhost') && r.resourceType() !== 'document' && (look.design.headFont || look.design.textFont)) outside.push(r.url());
        const m = /\/site-design\/fonts\/files\/(.+?)-latin/.exec(u.pathname); if (m && !own.has(m[1])) wrong.push(m[1]);
      });
      for (const [kind, url] of [...Object.entries(MAIN), ['submit', '/submit/']]) {
        await p.goto(BASE + url, { waitUntil: 'networkidle' });
        await p.evaluate(() => document.fonts.ready);
        for (const f of await p.evaluate(layoutFaults)) { if (look.key === 'today') baseline.set(`${width} ${kind} ${f}`, 1); else if (!baseline.has(`${width} ${kind} ${f}`)) faults.push(`${width} ${kind}: ${f}`); }
        for (const t of await p.evaluate(() => [...document.querySelectorAll('.btn, .chip, .header-search, .icon-btn, .section-nav-row .nav a, .block-head a.more')].filter((e) => e.checkVisibility() && !e.closest('.mobile-nav') && e.getBoundingClientRect().height < 43.5).map((e) => `${e.className} ${Math.round(e.getBoundingClientRect().height)}`))) small.push(`${width} ${kind}: ${t}`);
        if (AXE) for (const v of await axe(p)) a11y.push(`${width} ${kind}: ${v}`);
        if (SHOTS && !(width === 390 && (kind === 'section' || kind === 'submit'))) await shot(p, path.join(SHOTS, `${look.key}-${kind}-${width}.png`));
      }
      await ctx.close();
    }
    check(`${look.key}: no sideways scrolling, cut or overlapping words on the home page, a story, a section page and the form at 390 and 1280px`, !faults.length, [...new Set(faults)].slice(0, 12).join('\n     '));
    check(`${look.key}: buttons, chips and menu links are 44px`, !small.length, [...new Set(small)].slice(0, 8).join('; '));
    if (look.key !== 'today') check(`${look.key}: fonts come only from this server, and only the chosen ones and today’s two`, !outside.length && !wrong.length, `${outside.slice(0, 3).join()} ${[...new Set(wrong)].join()}`);
    if (AXE) check(`${look.key}: axe finds nothing`, !a11y.length, [...new Set(a11y)].slice(0, 8).join('\n     '));
  }

  /* ===== right to left, very long words, print, fallbacks ===== */
  {
    const faults = [];
    const long = 'Unwahrscheinlichkeitsberechnungsgrundlagenforschungsgemeinschaft';
    for (const key of ['bold', 'poster', 'scrapbook', 'broadsheet']) {
      await save({ ...STYLE_SETS.find((s) => s.key === key).design, headSize: 'larger', headCaps: 'upper', headSpacing: 'wide' });
      const ctx = await context({ viewport: { width: 360, height: 800 } }); const p = await ctx.newPage();
      for (const url of Object.values(MAIN)) {
        await p.goto(BASE + url, { waitUntil: 'networkidle' });
        await p.evaluate((w) => { for (const h of document.querySelectorAll('main :is(h1, h2, h3)')) h.textContent = `${w} ${h.textContent}`; }, long);
        // What sticks out of the page, leaving out what scrolls on its own and what is parked off screen on purpose.
        const wide = () => p.evaluate(() => Math.max(0, ...[...document.querySelectorAll('body *')].filter((el) => el.checkVisibility() && !el.closest('.skip, .skip-link, .sr-only, dialog, .mobile-nav') && ![...(function* () { for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) yield a; })()].some((a) => getComputedStyle(a).overflowX !== 'visible')).map((el) => { const r = el.getBoundingClientRect(); return r.width > 2 ? Math.round(Math.max(r.right - document.documentElement.clientWidth, -r.left)) : 0; })));
        if (await wide() > 1) faults.push(`${key} ${url} long words ${await wide()}px`);
        await p.evaluate(() => { document.documentElement.dir = 'rtl'; });
        if (await wide() > 1) faults.push(`${key} ${url} right to left ${await wide()}px`);
      }
      await ctx.close();
    }
    check('very long words, all capitals, larger headlines and right to left stay within a 360px screen', !faults.length, faults.join('; '));
    const paint = [];
    for (const key of ['bold', 'warm', 'scrapbook']) {
      await save(STYLE_SETS.find((s) => s.key === key).design, { theme: 'brick' });
      const ctx = await context(); const p = await ctx.newPage();
      await p.emulateMedia({ media: 'print' });
      for (const url of Object.values(MAIN)) {
        await p.goto(BASE + url, { waitUntil: 'networkidle' });
        const list = await p.evaluate(() => [...document.querySelectorAll('body *')].filter((el) => el.checkVisibility() && [...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())).map((el) => { const c = getComputedStyle(el); return `${c.color} / ${c.backgroundColor}`; }));
        const other = list.filter((c) => c !== 'rgb(0, 0, 0) / rgba(0, 0, 0, 0)');
        if (list.length < 5 || other.length) paint.push(`${key} ${url}: ${[...new Set(other)].join(' ')}`);
      }
      await ctx.close();
    }
    check('paper is black on white under a design', !paint.length, paint.join('; '));
  }

  /* ===== the settings screen ===== */
  await save({});
  {
    const ctx = await context({ javaScriptEnabled: false }, 'admin'); const p = await ctx.newPage();
    await p.goto(`${BASE}/admin/appearance`);
    check('without JavaScript there is no live panel, and the preview buttons are there', !(await p.locator('[data-preview]').isVisible()) && await p.locator('button[name="page"][value="home"]').isVisible() && await p.locator('button[name="page"][value="section"]').isVisible());
    await p.locator('button[name="set"][value="journal"]').click(); await p.waitForLoadState();
    check('without JavaScript a style set fills the form, unsaved', await p.locator('select[name="sd_headFont"]').inputValue() === 'newsreader' && !row().design && (await p.textContent('[data-staged]')).includes('not saved'));
    await p.locator('[data-save] button').click(); await p.waitForLoadState();
    check('without JavaScript Save saves it', readDesign(row().design).design.headFont === 'newsreader');
    await p.locator('button[name="set"][value="today"]').click(); await p.waitForLoadState();
    check('“Back to today’s look” is staged', await p.locator('select[name="sd_headFont"]').inputValue() === '' && !!row().design);
    await p.locator('[data-save] button').click(); await p.waitForLoadState();
    check('and saved: nothing is left', row().design === '');
    const popup = ctx.waitForEvent('page'); await p.locator('button[name="page"][value="home"]').click();
    const tab = await popup; await tab.waitForLoadState();
    check('a preview button opens the page in a new tab', (await tab.content()).includes('Preview: not saved.'));
    await ctx.close();
  }
  {
    const faults = [];
    for (const [width, dark] of [[1280, false], [1280, true], [390, false], [390, true], [360, false]]) {
      const ctx = await context({ viewport: { width, height: 900 }, colorScheme: dark ? 'dark' : 'light' }, 'admin'); const p = await ctx.newPage();
      if (dark) db.prepare("UPDATE users SET color_scheme='dark', new_dashboard=1 WHERE id=?").run(sessions.admin.id);
      await p.goto(`${BASE}/admin/appearance`, { waitUntil: 'networkidle' });
      if (width > 1100) {
        await p.frameLocator('.sd-frame iframe').locator('.site-header').waitFor({ timeout: 15000 });
        check(`${width}${dark ? ' dark' : ''}: the preview is beside the choices and shows the home page`, await p.locator('.sd-preview').isVisible() && !(await p.locator('[data-preview-open]').isVisible()));
        if (!dark) {
          await p.locator('button[name="set"][value="modern"]').click();
          await p.waitForFunction(() => document.querySelector('.sd-frame iframe').contentDocument?.documentElement?.dataset.sdHead === 'outfit', null, { timeout: 15000 });
          check('with JavaScript a style set fills the choices and the preview follows, nothing saved', await p.locator('select[name="sd_textFont"]').inputValue() === 'work-sans' && !row().design);
          await p.locator('select[name="sd_card"]').selectOption('boxed');
          await p.waitForFunction(() => document.querySelector('.sd-frame iframe').contentDocument?.documentElement?.dataset.sdCard === 'boxed', null, { timeout: 15000 });
          await p.locator('[data-preview-page]').selectOption('story');
          await p.frameLocator('.sd-frame iframe').locator('#article-body').waitFor({ timeout: 15000 });
          await p.locator('[data-preview-page]').selectOption('section');
          await p.frameLocator('.sd-frame iframe').locator('.page-head').waitFor({ timeout: 15000 });
          await p.locator('.sd-width button[data-width="390"]').click();
          check('the preview follows a single choice, shows a story and a section, and a phone width', await p.locator('.sd-frame iframe').evaluate((f) => f.style.width) === '390px');
          await p.locator('[data-preview-page]').selectOption('home');
          await p.locator('.sd-width button[data-width="1280"]').click();
          await delay(800);
        }
      } else {
        check(`${width}: the preview is on demand`, !(await p.locator('.sd-preview').isVisible()) && await p.locator('[data-preview-open]').isVisible());
        await p.locator('[data-preview-open]').click();
        await p.frameLocator('.sd-frame iframe').locator('.site-header').waitFor({ timeout: 15000 });
        const focused = await p.evaluate(() => document.activeElement?.hasAttribute('data-preview-close'));
        if (SHOTS && width === 390 && !dark) await p.screenshot({ path: path.join(SHOTS, 'settings-preview-390.png') });
        await p.keyboard.press('Escape');
        check(`${width}: it opens with focus on Close, and Escape closes it back to its button`, focused && !(await p.locator('.sd-preview').isVisible()) && await p.evaluate(() => document.activeElement?.hasAttribute('data-preview-open')));
      }
      const extra = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (extra > 1) faults.push(`${width}: ${extra}px sideways`);
      const tiny = await p.evaluate(() => [...document.querySelectorAll('.appearance-editor :is(button, select), .sd-preview :is(button, select)')].filter((e) => e.checkVisibility() && !e.classList.contains('sr-only') && e.getBoundingClientRect().height < 43.5).map((e) => e.outerHTML.slice(0, 60)));
      if (tiny.length) faults.push(`${width}: under 44px: ${tiny.join(' ')}`);
      if (AXE) for (const v of await axe(p)) faults.push(`${width}${dark ? ' dark' : ''} axe ${v}`);
      if (dark && !(await p.evaluate(() => { const c = getComputedStyle(document.body).backgroundColor.match(/\d+/g).map(Number); return c[0] + c[1] + c[2] < 200; }))) faults.push(`${width}: not dark`);
      if (width > 1100) {
        await delay(1500);
        if (!(await p.locator('.sd-frame iframe').evaluate((f) => f.contentDocument.body.innerText.includes('A connected community')))) faults.push(`${width}: the preview is empty`);
      }
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `settings-${width}${dark ? '-dark' : ''}.png`), fullPage: true, animations: 'disabled' });
      if (dark) db.prepare("UPDATE users SET color_scheme='device', new_dashboard=0 WHERE id=?").run(sessions.admin.id);
      await ctx.close();
    }
    check(`the settings screen at 1280 and 390 (light, and dark on the new dashboard) and 360px: nothing sideways, 44px controls${AXE ? ', axe clean' : ''}`, !faults.length, faults.join('\n     '));
  }

  /* ===== an earlier release on the same database ===== */
  await stop(server); db.close();
  const oldRoot = process.env.OLD_ROOT || baseRoot;
  if (!oldRoot) console.log('SKIPPED: the earlier release on the same database (set OLD_ROOT to its built checkout).');
  else {
  const R = path.join(scratch, 'rollback'); fs.cpSync(OLD_DATA, R, { recursive: true });
  fs.rmSync(path.join(R, 'imconnected.db')); for (const f of ['-wal', '-shm']) fs.rmSync(path.join(R, `imconnected.db${f}`), { force: true });
  {
    // A database the earlier release makes itself, with a theme saved by it.
    let prior = start(oldRoot, PORT + 1, R, 'old', '/news/'); check('the earlier release makes a new database', await prior.ready);
    await get('/news/', null, {}, OLD); await stop(prior);
    db = openDatabase(R);
    const stamp = Date.now();
    const id = Number(db.prepare("INSERT INTO users(email,name,role,access,status,created_at,updated_at) VALUES('old@synthetic.invalid','Synthetic old','admin','full','active',?,?)").run(stamp, stamp).lastInsertRowid);
    const token = randomBytes(32).toString('base64url'); db.prepare('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)').run(sha(token), id, stamp, stamp, stamp + 3600000);
    sessions.old = { id, token };
    db.close();
    prior = start(oldRoot, PORT + 1, R, 'old', '/admin/login'); await prior.ready;
    check('it saves a theme', (await post('/admin/appearance', { version: '0', theme: 'brick' }, 'old', OLD)).status === 200); await stop(prior);
    const next = start(ROOT, PORT, R, 'upgraded'); await next.ready; db = openDatabase(R);
    check('upgraded: the theme is kept, the look is otherwise today’s', row().theme === 'brick' && row().design === '' && !htmlTag((await get('/news/')).text).includes('data-sd'));
    check('a design is saved on it', (await post('/admin/appearance', fields({ headFont: 'lora', card: 'lined' }, { theme: 'brick' }), 'old')).status === 200 && !!row().design);
    const chosen = row().design; await stop(next); db.close();
    prior = start(oldRoot, PORT + 1, R, 'old again'); await prior.ready;
    const back = [];
    for (const url of ['/', '/news/', '/submit/', '/admin/appearance']) back.push((await get(url, url.startsWith('/admin') ? 'old' : null, {}, OLD)).status);
    check('the earlier release runs on the newer database, showing today’s look with the theme', back.join() === '200,200,200,200' && !(await get('/news/', null, {}, OLD)).text.includes('data-sd'), back.join());
    check('it can still save its theme', (await post('/admin/appearance', { version: '2', theme: 'cedar' }, 'old', OLD)).status === 200);
    await stop(prior);
    db = openDatabase(R);
    check('and the choices are still there for the next upgrade', row().design === chosen && row().theme === 'cedar');
    db.close(); db = openDatabase(DATA);
  }
  }
  console.log(`\n${checks} checks passed${failed.length ? `, ${failed.length} FAILED: ${failed.join('; ')}` : ''}.`);
  if (failed.length) process.exitCode = 1;
} catch (e) {
  console.error(e); console.error(logs.slice(-30).join('')); process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  for (const s of servers) await stop(s).catch(() => {});
  try { db?.close(); } catch {}
  fs.rmSync(scratch, { recursive: true, force: true });
}
