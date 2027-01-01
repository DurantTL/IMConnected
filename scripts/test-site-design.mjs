// Issue #282 (part one): fonts, styles and style sets of the public site. The rules, the font files, contrast over the
// combinations of themes and choices (measured from what the browser paints), saving, preview, unchanged default pages,
// an older release on the same database, every style set at phone and computer width, print and accessibility, against
// real servers on throwaway DATA_DIRs with synthetic data only.
// Part two (more front page designs and page parts on the home page) is in the groups "home", "editor" and "layouts".
//   ONLY=design,home,editor,layouts runs only those groups (default all); each ends within a few minutes.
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
import { DESIGNS, EXTRA_DESIGNS, HOME_CSS_VERSION, needsHomeCss, defaultBlocks, normalizeHomepageBlocks, readableHomepageBlocks, keepUnknownBlocks } from '../src/lib/homepage-layout.ts';
import { PART_TYPES, INTERACTIVE_TYPES, PART_LIMIT, normalizePart, readPartForm } from '../src/lib/homepage-parts.ts';
import { withoutEntranceScript } from './without-entrance-script.mjs';
import { findPlaywright } from './test-browser.mjs';
/** The parts of issue #282; the interactive ones (#283) have their own suite, test-motion-parts.mjs. */
const PLAIN_TYPES = PART_TYPES.filter((t) => !INTERACTIVE_TYPES.includes(t));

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
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const want = (group) => !ONLY.length || ONLY.includes(group);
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
  const server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: root, env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir, SITE_URL: `http://localhost:${port}`, AUTH_SECRET: 'synthetic-design-auth-' + 's'.repeat(40), AGENT_API_TOKEN: '', PUBLISH_TOKEN: '', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', PHOTO_TWINS_DELAY_MS: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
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

async function seed(page, DATA_DIR = DATA) {
  const DATA = DATA_DIR;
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
    if ([...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim().length > 1) || el.matches('.sep')) {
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
const normalize = (s) => withoutEntranceScript(s).replace(/\/_astro\/[^"'?]+?\.css/g, '/_astro/style.css').replace(/\/_astro\/([^"'?]+?)\.[\w-]{8}\.js/g, '/_astro/$1.js').replaceAll(OLD, BASE).replace(/"generated": "[^"]+"/, '"generated": ""');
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

/* ===================== part two: the home page ===================== */
const NEW_DESIGNS = [...EXTRA_DESIGNS];
const PART_SAMPLES = (shas, author) => [
  { type: 'quote', text: 'A made-up line about neighbors looking after one another through a long winter.', by: 'A sample saying' },
  { type: 'links', heading: 'Find what you need', links: [{ label: 'Find a church', href: '/churches/' }, { label: 'Send us a story', href: '/submit/' }, { label: 'Read past issues', href: '/issues/' }] },
  { type: 'phototext', heading: 'A sample welcome', text: 'A made-up paragraph inviting readers to take part.\nA second made-up paragraph with a little more to say about it.', photos: [{ sha: shas[0], alt: 'A made-up building among hills.' }] },
  { type: 'gallery', heading: 'In pictures', photos: shas.slice(0, 5).map((sha, i) => ({ sha, alt: `Made-up picture ${i + 1}.` })) },
  { type: 'faq', heading: 'Questions people ask', questions: [{ q: 'Who can send a story?', a: 'Anyone in the sample conference. This answer is made up.' }, { q: 'How long should it be?', a: 'A few paragraphs are plenty.' }] },
  { type: 'countdown', heading: 'Coming up' },
  { type: 'button', heading: 'Support the sample ministry', text: 'A made-up invitation to give.', label: 'Give online', href: 'https://example.org/give' },
  { type: 'people', heading: 'Who writes for us', people: [author] },
];
let keys = 0;
const partBlock = (part, visible = true) => ({ key: `part-t${(++keys).toString(36).padStart(6, '0')}`, visible, part });
/** The fields of the editor's form for a layout, as a browser posts them. */
function layoutForm(blocks, design, extra = {}) {
  const f = [['version', String(db.prepare('SELECT version FROM homepage_layout WHERE id=1').get()?.version ?? 0)], ['page_user', String(sessions.admin.id)]];
  if (design !== null) f.push(['design', design]);
  blocks.forEach((b, i) => {
    f.push([`key.${i}`, b.key]); if (b.visible) f.push([`visible.${i}`, 'on']); if (b.section) f.push([`section.${i}`, b.section]);
    const p = b.part; if (!p) return;
    const add = (name, v) => f.push([`p.${i}.${name}`, String(v)]);
    add('type', p.type);
    for (const k of ['heading', 'text', 'by', 'label', 'href']) if (p[k] !== undefined) add(k, p[k]);
    (p.links ?? []).forEach((l, j) => { add(`link.${j}`, l.label); add(`url.${j}`, l.href); });
    (p.questions ?? []).forEach((q, j) => { add(`q.${j}`, q.q); add(`a.${j}`, q.a); });
    (p.photos ?? []).forEach((x, j) => { add(`sha.${j}`, x.sha); add(`alt.${j}`, x.alt); });
    (p.people ?? []).forEach((x) => add('people', x));
  });
  for (const [k, v] of Object.entries(extra)) { const at = f.findIndex(([n]) => n === k); if (at >= 0) f.splice(at, 1); f.push([k, String(v)]); }
  return f;
}
async function editorPost(blocks, design = 'classic', action = 'save', extra = {}, role = 'admin', base = BASE, url = '/admin/homepage') {
  return post(url, layoutForm(blocks, design, { action, ...extra }), role, base);
}
const saved = () => db.prepare('SELECT * FROM homepage_layout WHERE id=1').get();
const savedBlocks = () => JSON.parse(saved()?.blocks ?? '[]');
const main = (html) => /<main\b[\s\S]*<\/main>/.exec(html)?.[0] ?? '';
const decode = (s) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n)).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const storiesIn = (html) => [...new Set([...main(html).matchAll(/href="\/stories\/([a-z0-9-]+)\/"/g)].map((m) => m[1]))].sort();
const withParts = (parts) => { const b = defaultBlocks(); b.splice(b.length - 1, 0, ...parts); return b; };

function homeRules() {
  check('eight front page designs, the first three as before', DESIGNS.join() === 'classic,newspaper,cover,mosaic,screen,issue,headline,split' && NEW_DESIGNS.join() === 'mosaic,screen,issue,headline,split');
  check('the address of home.css changes when the file does', sha(read('public/site-design/home.css')).startsWith(HOME_CSS_VERSION), `set HOME_CSS_VERSION to ${sha(read('public/site-design/home.css')).slice(0, 8)}`);
  check('home.css is linked only for a newer design or a shown part', !needsHomeCss(defaultBlocks(), 'classic') && !needsHomeCss(defaultBlocks(), 'cover') && needsHomeCss(defaultBlocks(), 'mosaic') && !needsHomeCss(withParts([partBlock({ type: 'quote', text: 'x' }, false)]), 'classic') && needsHomeCss(withParts([partBlock({ type: 'quote', text: 'x' })]), 'classic'));
  const refused = (part) => { try { normalizePart(part); return ''; } catch (e) { return e.message; } };
  const long = (n) => 'x'.repeat(n);
  check('every limit is refused with a message that names the field, and nothing is cut', /at most 300 characters \(now 301\)/.test(refused({ type: 'quote', text: long(301) })) && /at most 80/.test(refused({ type: 'links', heading: long(81) })) && /at most 8 links/.test(refused({ type: 'links', links: Array(9).fill({ label: 'a', href: '/a/' }) })) && /at most 1000/.test(refused({ type: 'faq', questions: [{ q: 'q', a: long(1001) }] })) && /at most 8 photos/.test(refused({ type: 'gallery', photos: Array(9).fill({ sha: 'a'.repeat(64), alt: 'x' }) })) && /at most 12 people/.test(refused({ type: 'people', people: Array.from({ length: 13 }, (_, i) => i + 1) })) && normalizePart({ type: 'quote', text: long(300) }).text.length === 300);
  check('half-filled rows, undescribed photos and unsafe addresses are refused', /needs both/.test(refused({ type: 'links', links: [{ label: 'a', href: '' }] })) && /needs both/.test(refused({ type: 'faq', questions: [{ q: 'q', a: '' }] })) && /describe photo 1/.test(refused({ type: 'gallery', photos: [{ sha: 'a'.repeat(64), alt: '' }] })) && ['javascript:alert(1)', 'http://example.org/', '//example.org/x', '/admin/', 'data:text/html,x'].every((href) => !!refused({ type: 'button', label: 'Go', href })) && !refused({ type: 'button', label: 'Go', href: '/news/' }) && !refused({ type: 'button', label: 'Go', href: 'https://example.org/' }));
  check('unknown types and extra fields are not stored', !!refused({ type: 'video' }) && !!refused(null) && JSON.stringify(normalizePart({ type: 'quote', text: 'a', email: 'x@synthetic.invalid', href: '/x/' })) === '{"type":"quote","text":"a"}');
  const many = Array.from({ length: PART_LIMIT + 1 }, () => partBlock({ type: 'countdown' }));
  const tooMany = () => { try { normalizeHomepageBlocks(withParts(many)); return ''; } catch (e) { return e.message; } };
  check('12 parts at most', PART_LIMIT === 12 && /at most 12 page parts/.test(tooMany()) && !!normalizeHomepageBlocks(withParts(many.slice(1))));
  const keep = partBlock({ type: 'quote', text: 'kept' }), newer = partBlock({ type: 'video', url: 'x' });
  const stored = withParts([keep, newer]), read1 = readableHomepageBlocks(stored);
  check('reading shows the parts this version knows; a newer type is left out of the page but kept by a save', read1.some((b) => b.key === keep.key && b.part.text === 'kept') && !read1.some((b) => b.key === newer.key) && keepUnknownBlocks(stored, read1).some((b) => b.key === newer.key && b.part.type === 'video'));
  check('a part that was removed does not come back', !keepUnknownBlocks(stored, read1.filter((b) => b.key !== keep.key)).some((b) => b.key === keep.key));
  const form = new FormData(); for (const [k, v] of Object.entries({ 'p.0.type': 'links', 'p.0.heading': 'H', 'p.0.link.0': 'A', 'p.0.url.0': '/a/', 'p.0.link.1': '', 'p.0.url.1': '' })) form.set(k, v);
  check('the form is read as typed, empty rows and all', readPartForm(form, 0).links.length === 2 && normalizePart(readPartForm(form, 0)).links.length === 1);
}

async function homeGroups() {
  homeRules();
  const playwright = findPlaywright('the home page browser checks');
  if (!playwright) return;
  browser ??= await playwright.chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  const drawing = await (await browser.newContext()).newPage();
  const HOME = path.join(scratch, 'home-data');
  await seed(drawing, HOME);
  const author = db.prepare("SELECT id FROM authors WHERE slug='sample-writer'").get().id;
  db.prepare("INSERT INTO authors(slug,name,title,bio,visible,created_at,updated_at) VALUES('sample-quiet','Sample Quiet','No stories yet','Made up.',1,?,?)").run(now, now);
  const quiet = db.prepare("SELECT id FROM authors WHERE slug='sample-quiet'").get().id;
  const shas = db.prepare("SELECT DISTINCT sp.sha256 AS s FROM story_photos sp JOIN stories st ON st.id=sp.story_id WHERE st.announcement IS NULL ORDER BY st.published_at DESC LIMIT 8").all().map((r) => r.s);
  const server = start(ROOT, PORT, HOME, 'home'); check('home: the server starts', await server.ready);
  if (want('home')) await homeBehavior({ author, quiet, shas, HOME, server });
  if (want('layouts') && !want('home')) await homeLooks({ author, shas });
  if (db?.isOpen) db.close();
  await stop(server);
  if (want('layouts') && want('home')) { // the group above leaves its data without photos: the looks get fresh data
    const LOOKS = path.join(scratch, 'looks-data'); await seed(drawing, LOOKS);
    const again = start(ROOT, PORT, LOOKS, 'layouts'); check('layouts: the server starts', await again.ready);
    await homeLooks({ author, shas });
    db.close(); await stop(again);
  }
  if (want('editor')) await homeEditor(drawing);
}

/* What the editor screen refuses, keeps and says, and what the page leaves out. Its own database and server. */
async function homeEditor(drawing) {
  const dir = path.join(scratch, 'editor-data'), SHOTS = process.env.SHOTS, AXE = process.env.AXE_JS && fs.existsSync(process.env.AXE_JS) ? fs.readFileSync(process.env.AXE_JS, 'utf8') : null; if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  await seed(drawing, dir);
  const run = (sql, ...v) => db.prepare(sql).run(...v), cta = defaultBlocks().length - 1;
  const shas = db.prepare("SELECT DISTINCT sp.sha256 AS s FROM story_photos sp JOIN stories st ON st.id=sp.story_id WHERE st.announcement IS NULL ORDER BY st.published_at DESC LIMIT 8").all().map((r) => r.s);
  const server = start(ROOT, PORT, dir, 'editor'); check('editor: the server starts', await server.ready);
  const alertOf = (t) => decode(/id="layout-error"[^>]*>\s*<p[^>]*>([\s\S]*?)<\/p>/.exec(t)?.[1] ?? /role="alert"[^>]*>([^<]*)/.exec(t)?.[1] ?? '');
  await editorPost(defaultBlocks(), 'classic');
  let r, html;

  /* 1. the size limit */
  const faq = (a = 'é'.repeat(980)) => partBlock({ type: 'faq', heading: 'Long answers', questions: Array.from({ length: 8 }, (_, i) => ({ q: `Sample ${i}?`, a })) });
  const faces = withParts(Array.from({ length: 4 }, () => faq('🙂'.repeat(490)))), four = withParts([faq(), faq(), faq(), faq()]), before = saved().version;
  r = await editorPost(four, 'classic');
  const size = [...JSON.stringify(four)].length;
  check('too much text in all is refused in plain words with the numbers, nothing typed is lost', r.status === 400 && size > 30000 && alertOf(r.text) === `The parts hold too much text together (${size.toLocaleString('en-US')} of 30,000 characters). Shorten or remove one.` && (r.text.match(/é{980}/g) ?? []).length === 32 && saved().version === before, `${r.status} ${alertOf(r.text)}`);
  check('counted as the database counts (characters, not UTF-16 units)', JSON.stringify(faces).length > 30000 && [...JSON.stringify(faces)].length < 30000 && (await editorPost(faces, 'classic')).status === 200 && savedBlocks().filter((b) => b.part).length === 4);
  const hoard = [...defaultBlocks(), { key: 'part-later', visible: true, part: { type: 'video', words: 'k'.repeat(26000) } }];
  run('UPDATE homepage_layout SET blocks=?, version=version+1', JSON.stringify(hoard));
  r = await editorPost(withParts([partBlock({ type: 'faq', questions: [{ q: 'Q?', a: 'z'.repeat(1000) }, { q: 'R?', a: 'z'.repeat(1000) }, { q: 'S?', a: 'z'.repeat(1000) }, { q: 'T?', a: 'z'.repeat(1000) }] })]), 'classic');
  check('kept parts of a later release count too', r.status === 400 && /hold too much text together \(30,\d{3} of 30,000/.test(alertOf(r.text)), alertOf(r.text));
  run('UPDATE homepage_layout SET blocks=?, version=version+1', JSON.stringify(defaultBlocks()));
  db.exec("CREATE TRIGGER break_layout BEFORE UPDATE ON homepage_layout BEGIN SELECT RAISE(ABORT, 'synthetic constraint words'); END");
  r = await editorPost(withParts([partBlock({ type: 'quote', text: 'Still typed' })]), 'classic');
  check('a database fault is never shown in its own words', r.status === 503 && !r.text.includes('synthetic constraint') && alertOf(r.text).includes('nothing was saved') && r.text.includes('Still typed'), `${r.status} ${alertOf(r.text)}`);
  db.exec('DROP TRIGGER break_layout');

  /* data of a later release */
  const later = withParts([{ key: 'part-newer', visible: true, tint: 'sand', part: { type: 'quote', text: 'Hello', style: 'wide' } }, { key: 'part-newerlinks', visible: true, part: { type: 'links', links: [{ label: 'News', href: '/news/', icon: 'star' }, { label: 'Kids', href: '/kids/' }] } }, ...Array.from({ length: 12 }, (_, i) => ({ key: `part-many${i}`, visible: true, part: { type: 'quote', text: `Number ${i}` } }))]);
  run('UPDATE homepage_layout SET blocks=?, version=version+1', JSON.stringify(later));
  const shown = readableHomepageBlocks(later).map((b) => (b.key === 'part-newer' ? { ...b, part: { ...b.part, text: 'Changed' } } : b.key === 'part-newerlinks' ? { ...b, part: { ...b.part, links: [...b.part.links].reverse() } } : b)).filter((b) => b.key !== 'part-many0');
  r = await editorPost(shown, 'classic');
  const after = Object.fromEntries(savedBlocks().map((b) => [b.key, b]));
  check('a later release’s fields on a block, a part and its rows survive a save', r.status === 200 && after['part-newer'].tint === 'sand' && after['part-newer'].part.style === 'wide' && after['part-newer'].part.text === 'Changed' && JSON.stringify(after['part-newerlinks'].part.links) === '[{"label":"Kids","href":"/kids/"},{"label":"News","href":"/news/","icon":"star"}]', JSON.stringify(after['part-newer']));
  check('stored parts beyond 12 survive too, and a removed one does not come back', !!after['part-many10'] && !!after['part-many11'] && !after['part-many0'] && savedBlocks().filter((b) => b.part).length === 13, Object.keys(after).join());
  await editorPost(defaultBlocks(), 'classic'); run('UPDATE homepage_layout SET blocks=?, version=version+1', JSON.stringify(defaultBlocks()));

  /* a photo that left the library */
  const lost = 'b'.repeat(64);
  const pictures = withParts([partBlock({ type: 'gallery', heading: 'In pictures', photos: [{ sha: shas[0], alt: 'One.' }, { sha: lost, alt: 'Two.' }] })]);
  r = await editorPost(pictures, 'classic');
  check('a chosen photo deleted meanwhile: the save says which part and photo', r.status === 400 && alertOf(r.text) === 'Photo gallery: In pictures: photo 2 is no longer in the photo library. Choose another, or remove it.' && r.text.includes('No longer in the library') && !savedBlocks().some((b) => b.part), alertOf(r.text));
  run('UPDATE homepage_layout SET blocks=?, version=version+1', JSON.stringify(pictures));
  r = await editorPost(pictures, 'classic');
  check('one that was already saved does not block other changes, and the editor says visitors don’t see it', r.status === 200 && r.text.includes('One photo is no longer in the photo library, so visitors don’t see it.') && !(await get('/')).text.includes(lost));

  /* /home-media when the layout can't be read */
  const media = async () => { const x = await fetch(`${BASE}/home-media/${shas[0]}`); return `${x.status} ${x.headers.get('cache-control')}`; };
  const fine = await media();
  db.exec('ALTER TABLE homepage_layout RENAME TO homepage_layout_x'); const unread = await media(); db.exec('ALTER TABLE homepage_layout_x RENAME TO homepage_layout');
  check('/home-media answers 503, uncached, when the layout can’t be read, and works again after', fine.startsWith('200') && unread === '503 no-store' && (await media()).startsWith('200'), `${fine} | ${unread}`);

  /* people who are no longer shown */
  const person = (slug, visible) => Number(run('INSERT INTO authors(slug,name,title,bio,visible,created_at,updated_at) VALUES(?,?,\'\',\'\',?,?,?)', slug, `Name of ${slug}`, visible, now, now).lastInsertRowid);
  const seen = Array.from({ length: 11 }, (_, i) => person(`sample-seen-${i}`, 1)), hidden = [person('sample-secret-1', 0), person('sample-secret-2', 0)], deleted = person('sample-deleted', 1);
  run('DELETE FROM authors WHERE id=?', deleted);
  r = await editorPost(withParts([partBlock({ type: 'people', people: [...seen, ...hidden] })]), 'classic');
  check('people: the limit says how many are chosen, and the hidden ones are counted out loud, never named', r.status === 400 && alertOf(r.text).includes('at most 12 people (now 13)') && r.text.includes('2 people chosen earlier are no longer shown, and count toward the 12 until removed.') && !r.text.includes('sample-secret') && r.text.includes(`value="drop-people:${cta}"`), alertOf(r.text));
  r = await editorPost(withParts([partBlock({ type: 'people', people: [...seen, ...hidden] })]), 'classic', `drop-people:${cta}`);
  check('people: the button takes them off, staged only', r.status === 200 && !/type="hidden" name="p\.\d+\.people"/.test(r.text) && !r.text.includes('drop-people') && (r.text.match(/name="p\.\d+\.people"[^>]*checked/g) ?? []).length === 11);
  r = await editorPost(withParts([partBlock({ type: 'people', people: [...seen, deleted, hidden[0]] })]), 'classic');
  check('people: a deleted profile is dropped and never counts; a hidden one is kept', r.status === 200 && savedBlocks().find((b) => b.part).part.people.join() === [...seen, hidden[0]].join(), `${r.status} ${alertOf(r.text)}`);

  /* links to pages that are not on the site */
  const links = withParts([partBlock({ type: 'links', links: [{ label: 'Not there yet', href: '/pages/sample-page/' }, { label: 'News', href: '/news/' }] }), partBlock({ type: 'button', heading: 'Band words', label: 'Open it', href: '/pages/sample-page/' })]);
  r = await editorPost(links, 'classic'); html = (await get('/')).text;
  check('links and buttons to a page that is not live are left out, and the editor says so', r.status === 200 && !main(html).includes('/pages/sample-page/') && !main(html).includes('Band words') && main(html).includes('part-linklist') && r.text.includes('“Not there yet” points to a page that is not on the site, so visitors don’t see that link.') && r.text.includes('“Open it” points to a page that is not on the site, so visitors don’t see this part.') && savedBlocks().filter((b) => b.part).length === 2);
  const page = Number(run("INSERT INTO pages(slug,content,created_at,updated_at) VALUES('sample-page','{}',?,?)", now, now).lastInsertRowid);
  run("UPDATE pages SET live=1, live_slug='sample-page' WHERE id=?", page);
  r = await editorPost(links, 'classic'); html = (await get('/')).text;
  check('and both come back when it is live', main(html).includes('/pages/sample-page/') && main(html).includes('Band words') && !r.text.includes('not on the site'));

  /* the form without script: Enter never saves, the photo search searches, Save is at both ends */
  await editorPost(defaultBlocks(), 'classic');
  html = (await get('/admin/homepage', 'admin')).text;
  const form = html.slice(html.indexOf('class="homepage-editor"'), html.lastIndexOf('</form>')), buttons = [...form.matchAll(/<button[^>]*>/g)].map((m) => m[0]);
  check('the form’s first button saves nothing and is hidden; Save layout is at the top and again last', buttons[0].includes('value="stage"') && buttons[0].includes('aria-hidden="true"') && buttons[0].includes('tabindex="-1"') && buttons.filter((b) => b.includes('value="save"')).length === 2 && buttons.at(-1).includes('value="save"'), buttons[0]);
  let version = saved().version;
  r = await post('/admin/homepage', layoutForm(withParts([partBlock({ type: 'quote', text: 'No action sent' })]), 'classic'));
  check('a post that names no action saves nothing', r.status === 200 && r.text.includes('No action sent') && saved().version === version);
  const bare = await context({ javaScriptEnabled: false }, 'admin'), n = await bare.newPage();
  const enter = async (p, field) => { await Promise.all([p.waitForNavigation(), field.press('Enter')]); };
  await n.goto(BASE + '/admin/homepage');
  await n.locator('button[value="add-part:gallery"]').click();
  await n.locator(`[name="p.${cta}.heading"]`).fill('Half finished');
  await enter(n, n.locator(`[name="p.${cta}.heading"]`));
  check('without script: Enter in a field stages and keeps the words', saved().version === version && await n.locator(`[name="p.${cta}.heading"]`).inputValue() === 'Half finished' && await n.locator('.homepage-unsaved').first().isVisible());
  await n.locator('details.part-fields summary').first().click();
  await n.locator(`button[value="pick:${cta}:0"]`).click();
  const all = await n.locator('.pf-grid li').count();
  await n.locator('[name=pq]').fill('nothing has these words');
  await enter(n, n.locator('[name=pq]'));
  check('without script: Enter in the photo search searches', saved().version === version && all > 0 && await n.locator('.pf-grid li').count() === 0 && await n.locator('[name=pq]').inputValue() === 'nothing has these words');
  await n.locator(`[name="p.${cta}.heading"]`).fill('Saved without script'); await n.locator('button[value="close"]').click();
  await Promise.all([n.waitForNavigation(), n.locator('button[value=save]').last().click()]);
  check('without script: Save layout saves', saved().version === version + 1 && savedBlocks().some((b) => b.part?.heading === 'Saved without script'));
  await bare.close();

  /* with script */
  await editorPost(defaultBlocks(), 'classic'); version = saved().version;
  const ctx = await context({}, 'admin'), q = await ctx.newPage();
  const open = async () => { await q.goto(BASE + '/admin/homepage', { waitUntil: 'networkidle' }); };
  const press = async (locator) => { await Promise.all([q.waitForNavigation({ waitUntil: 'networkidle' }), locator.click()]); await q.waitForTimeout(150); };
  const add = async (type) => { await q.locator('details.homepage-parts').evaluate((d) => { d.open = true; }); await press(q.locator(`button[value="add-part:${type}"]`)); };
  /** Whether leaving is warned about; stays on the page. */
  const warned = async () => { let asked = false; const seen = (d) => { asked = d.type() === 'beforeunload'; void d.dismiss(); }; q.on('dialog', seen); await q.goto(BASE + '/admin/account').catch(() => {}); await q.waitForTimeout(100); q.off('dialog', seen); return asked && q.url().includes('/admin/homepage'); };
  await open(); await add('links');
  await q.locator(`[name="p.${cta}.link.0"]`).fill('Only words');
  await q.locator(`[name="p.${cta}.link.0"]`).press('Enter'); await q.waitForTimeout(400);
  check('Enter in a field saves nothing and leaves the words and the caret', saved().version === version && await q.evaluate(() => document.activeElement.value) === 'Only words');
  check('leaving with a staged part is warned about', await warned() && await q.locator(`[name="p.${cta}.link.0"]`).inputValue() === 'Only words');
  for (const [width, height] of [[1280, 900], [390, 844]]) {
    await q.setViewportSize({ width, height });
    await press(q.locator('button[value=save]').first());
    const at = await q.evaluate(() => {
      const el = document.activeElement, id = el.getAttribute('aria-describedby'), why = id && document.getElementById(id), box = why?.getBoundingClientRect(), group = document.querySelector('.part-body[role=group]');
      return { id: el.id, words: why?.textContent.trim(), seen: !!box && box.top >= 0 && box.bottom <= innerHeight, inside: !!why?.closest('.homepage-row')?.contains(el), group: group?.getAttribute('aria-describedby') === id, link: document.querySelector('#layout-error a')?.getAttribute('href'), top: document.querySelector('#layout-error p')?.textContent };
    });
    const words = 'Quick links: link 1 needs both its words and its address.';
    check(`${width}px: a refused save says why inside the part, on screen, tied to the focused control; the summary at the top links there`, at.words === words && at.seen && at.inside && at.group && at.top === words && at.link === `#${at.id}` && saved().version === version, JSON.stringify(at));
    if (SHOTS) { await q.screenshot({ path: path.join(SHOTS, `refused-part-${width}.png`) }); await q.evaluate(() => scrollTo(0, 0)); await q.screenshot({ path: path.join(SHOTS, `refused-top-${width}.png`) }); }
  }
  await q.setViewportSize({ width: 1280, height: 900 });
  check('leaving after a refused save is warned about', await (async () => { await q.locator(`[name="p.${cta}.url.0"]`).fill('/news/'); return warned(); })());

  /* signed out, or someone else, before Save */
  const cookie = (token) => ctx.setExtraHTTPHeaders({ Cookie: `__Host-imc_session=${token}` });
  const answer = async () => { await q.locator('button[value=save]').last().click(); await q.locator('[data-send-lost]').waitFor({ state: 'visible', timeout: 5000 }).catch(() => {}); return { words: await q.locator('[data-lost-text]').textContent(), box: await q.locator('[data-send-lost]').boundingBox(), here: q.url().includes('/admin/homepage') && await q.locator(`[name="p.${cta}.link.0"]`).inputValue().catch(() => '') === 'Only words' }; };
  await cookie('ended');
  let lostNow = await answer();
  check('signed out: Save sends nothing, says so on screen, and the text stays', lostNow.here && /signed out/.test(lostNow.words) && lostNow.box?.y >= 0 && lostNow.box?.y < 900 && saved().version === version, JSON.stringify(lostNow));
  await q.locator('button[value^="up:"]').nth(3).click(); await q.waitForTimeout(500);
  check('signed out: a button that only stages keeps the text too', q.url().includes('/admin/homepage') && await q.locator(`[name="p.${cta}.link.0"]`).inputValue().catch(() => '') === 'Only words');
  await cookie(sessions.editor.token);
  lostNow = await answer();
  check('someone else signed in: the same', lostNow.here && /Someone else/.test(lostNow.words) && saved().version === version, JSON.stringify(lostNow));
  await cookie(sessions.admin.token); run('UPDATE sessions SET mfa_passed=0 WHERE user_id=?', sessions.admin.id);
  lostNow = await answer();
  check('two-step sign-in needed: the same', lostNow.here && /Two-step/.test(lostNow.words) && saved().version === version, JSON.stringify(lostNow));
  run('UPDATE sessions SET mfa_passed=1 WHERE user_id=?', sessions.admin.id);
  const [tab] = await Promise.all([ctx.waitForEvent('page'), q.locator('button[value=preview]').click()]); await tab.waitForLoadState();
  check('Preview opens its own tab and this one is still protected', (await tab.content()).includes('Preview: not saved') && await q.locator(`[name="p.${cta}.link.0"]`).inputValue() === 'Only words' && await warned());
  await tab.close();
  await press(q.locator('button[value=save]').last());
  check('signed in again: the lower Save saves, and leaving is quiet after it', saved().version === version + 1 && savedBlocks().some((b) => b.part?.links?.[0]?.label === 'Only words') && !await warned());
  await open();
  await q.locator('details.part-fields').first().evaluate((d) => { d.open = true; });
  await q.locator(`[name="p.${cta}.link.0"]`).fill('Typed on a saved page');
  check('typing on a saved page says it is unsaved, and leaving is warned about', await q.locator('[data-typed]').isVisible() && await warned());
  for (const [role, status] of [['admin', 204], ['editor', 404]]) check(`the sign-in question answers ${status} to the ${role} and changes nothing`, (await post('/api/admin/profile/check', { need: 'homepage' }, role)).status === status);
  await ctx.close();

  /* the new notices in every width, and in the dark dashboard */
  run("UPDATE pages SET live=0");
  run('UPDATE homepage_layout SET blocks=?, version=version+1', JSON.stringify(withParts([partBlock({ type: 'people', heading: 'Meet us', people: [seen[0], hidden[0]] }), partBlock({ type: 'gallery', photos: [{ sha: lost, alt: 'Gone.' }] }), partBlock({ type: 'button', heading: 'Band', label: 'Open it', href: '/pages/sample-page/' }), partBlock({ type: 'links', links: [{ label: 'News', href: '/news/' }] })])));
  const rough = [];
  for (const [width, dark] of [[1280, false], [1280, true], [390, true], [360, false]]) {
    if (dark) run("UPDATE users SET color_scheme='dark', new_dashboard=1 WHERE id=?", sessions.admin.id);
    const c = await context({ viewport: { width, height: 900 } }, 'admin'), w = await c.newPage();
    await w.goto(BASE + '/admin/homepage', { waitUntil: 'networkidle' });
    await w.evaluate(() => { for (const d of document.querySelectorAll('details.part-fields')) d.open = true; });
    await w.locator(`[name="p.${cta + 3}.url.0"]`).fill('');
    await Promise.all([w.waitForNavigation({ waitUntil: 'networkidle' }), w.locator('button[value=save]').first().click()]);
    await w.evaluate(() => { for (const d of document.querySelectorAll('details.part-fields')) d.open = true; });
    await c.setExtraHTTPHeaders({ Cookie: '__Host-imc_session=ended' });
    await w.locator('button[value=save]').last().click(); await w.locator('[data-send-lost]').waitFor({ state: 'visible' });
    const at = await w.evaluate(() => ({ seen: ['.layout-error', '.part-wrong', '.homepage-unseen', '[data-send-lost]', '[value^=drop-people]'].filter((s) => !document.querySelector(s)?.checkVisibility()), over: document.documentElement.scrollWidth - innerWidth, small: [...document.querySelectorAll('.layout-error a, [data-send-lost] a, .homepage-editor button')].filter((e) => e.checkVisibility() && e.getBoundingClientRect().height < (document.body.classList.contains('nd') && matchMedia('(min-width: 1024px) and (pointer: fine)').matches ? 31.5 : 43.5)).length }));
    if (at.seen.length || at.over > 1 || at.small) rough.push(`${width}${dark ? ' dark' : ''}: ${JSON.stringify(at)}`);
    if (AXE) { await w.addScriptTag({ content: AXE }); for (const v of await w.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'] })).violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`))) rough.push(`${width}${dark ? ' dark' : ''}: axe ${v}`); }
    if (SHOTS) await w.screenshot({ path: path.join(SHOTS, `notices-${width}${dark ? '-dark' : ''}.png`), fullPage: true, animations: 'disabled' });
    await c.close();
    if (dark) run("UPDATE users SET color_scheme='device', new_dashboard=0 WHERE id=?", sessions.admin.id);
  }
  check(`the refusal, the notices and the sign-in box at 1280 (light and dark), 390 dark and 360px: nothing sideways, targets large enough (32px with a mouse on a wide window, else 44px)${AXE ? ', axe clean' : ''}`, !rough.length, rough.join('\n     '));

  /* labels and long headlines in the new layouts */
  const pub = await (await context()).newPage();
  run("UPDATE stories SET featured=1, rev=rev+1 WHERE slug IN ('sample-story','sample-youth','sample-schools','sample-camp')");
  const height = async (design) => { await editorPost(defaultBlocks(), design); await pub.goto(BASE + '/', { waitUntil: 'networkidle' }); return pub.evaluate(() => Math.min(...[...document.querySelectorAll('.top-stories .kicker')].filter((k) => k.checkVisibility()).map((k) => { const s = getComputedStyle(k); return parseFloat(s.lineHeight) / parseFloat(s.fontSize); }))); };
  const lines = {}; for (const d of [...NEW_DESIGNS, 'cover']) lines[d] = await height(d);
  check('labels have a line height of 1.4 in the new layouts; Magazine cover is as it was', NEW_DESIGNS.every((d) => lines[d] >= 1.39) && lines.cover === 1, JSON.stringify(lines));
  const title = 'A very long made-up headline about the sample congregation gathering to repair the roof, repaint every classroom and plant an orchard together before the first frost arrives in the sample valley this fall'.padEnd(200, '.').slice(0, 200);
  run("UPDATE stories SET title=?, rev=rev+1 WHERE slug IN ('sample-story','sample-youth','sample-schools','sample-camp')", title);
  await editorPost(defaultBlocks(), 'mosaic');
  const covered = [];
  for (const width of [360, 390, 720, 900, 1024, 1280]) {
    await pub.setViewportSize({ width, height: 900 }); await pub.goto(BASE + '/', { waitUntil: 'networkidle' });
    for (const x of await pub.evaluate(() => [...document.querySelectorAll('.top-mosaic .tile-over')].map((t) => { const m = t.querySelector('.media').getBoundingClientRect(), c = t.querySelector('.card-copy').getBoundingClientRect(), h = t.querySelector('h2, h3'); return { lead: t.matches('.tile-lead'), row: c.left >= m.right - 1 || c.right <= m.left + 1, share: Math.round(100 * c.height / m.height), size: parseFloat(getComputedStyle(h).fontSize), whole: h.scrollHeight <= h.clientHeight + 2 && h.getBoundingClientRect().bottom <= c.bottom + 1 && h.textContent.length === 200 }; }))) if (!x.whole || x.size < 15 || (!x.row && x.share > 70)) covered.push(`${width}: ${JSON.stringify(x)}`);
    if (SHOTS && [390, 1280].includes(width)) await pub.locator('.top-stories').screenshot({ path: path.join(SHOTS, `mosaic-long-${width}.png`), animations: 'disabled' });
  }
  check('a 200-character headline in the mosaic is whole and leaves at least 30% of each photo clear', !covered.length, covered.join('\n     '));
  await pub.context().close();
  db.close(); await stop(server);
}

async function homeBehavior({ author, quiet, shas, HOME, server }) {
  const plain = (await get('/')).text;
  check('home: nothing chosen links no new stylesheet', !plain.includes('/site-design/') && !plain.includes('data-design') && !plain.includes('home-part'));
  let r = await get('/admin/homepage', 'admin');
  check('editor: eight designs with a wireframe each, and the eight parts to add', r.status === 200 && (r.text.match(/name="design" value="/g) ?? []).length === 8 && (r.text.match(/<svg viewBox="0 0 120 72"/g) ?? []).length === 8 && PART_TYPES.every((t) => r.text.includes(`value="add-part:${t}"`)) && r.text.includes(`name="page_user" value="${sessions.admin.id}"`));

  /* every design: the same stories, one priority photo, only the Top stories block */
  await editorPost(defaultBlocks(), 'classic');
  const classic = (await get('/')).text;
  for (const design of DESIGNS) {
    check(`${design}: saved`, (await editorPost(defaultBlocks(), design)).status === 200 && saved().design === design);
    const html = (await get('/')).text;
    check(`${design}: the same stories as Classic, one priority photo, one h1`, storiesIn(html).join() === storiesIn(classic).join() && (html.match(/fetchpriority="high"/g) ?? []).length === (design === 'classic' ? 0 : 1) && (main(html).match(/<h1\b/g) ?? []).length === 1, `${storiesIn(html).join()} | ${(html.match(/fetchpriority="high"/g) ?? []).length}`);
    if (NEW_DESIGNS.includes(design)) check(`${design}: home.css is linked, and the page says which design it is`, html.includes(`/site-design/home.css?v=${HOME_CSS_VERSION}`) && html.includes(`data-design="${design}"`));
  }
  check('issue: the latest issue with stories stands beside the news', await (async () => { await editorPost(defaultBlocks(), 'issue'); const h = main((await get('/')).text); return h.includes('class="top-print"') && h.includes('href="/issues/2/"') && h.includes('A second sample issue'); })());

  /* parts: saved, shown, escaped */
  const samples = PART_SAMPLES(shas, author).map((p) => partBlock(p));
  r = await editorPost(withParts(samples), 'classic');
  check('parts: all eight types save', r.status === 200 && savedBlocks().filter((b) => b.part).length === 8, r.text.match(/role="alert">([^<]*)/)?.[1]);
  let html = (await get('/')).text;
  const body = decode(main(html));
  check('parts: each is on the page with its words', ['A made-up line about neighbors', 'A sample saying', 'Find a church', 'A sample welcome', 'A second made-up paragraph', 'In pictures', 'Who can send a story?', 'Coming up', 'days until', 'Sample community supper', 'Give online', 'Who writes for us', 'Sample Writer'].every((w) => body.includes(w)) && PLAIN_TYPES.every((t) => html.includes(`home-part part-${t}`)) && html.includes('<details>') && html.includes('/site-design/home.css'));
  check('parts: the countdown counts whole days on the America/Chicago calendar', body.includes(`>${Math.round((Date.parse(day(-9)) - Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date()))) / DAY)}</strong><span>days until`), body.match(/part-days">[^/]*/)?.[0]);
  check('parts: photos come from /home-media with their descriptions, the person from the public profile photo or an initial, no address book', html.includes(`src="/home-media/${shas[0]}"`) && html.includes('alt="A made-up building among hills."') && main(html).includes('href="/authors/sample-writer/"') && !main(html).includes('@synthetic.invalid'));
  const evil = '<img src=x onerror=alert(1)> "&';
  await editorPost(withParts([partBlock({ type: 'quote', text: evil, by: evil }), partBlock({ type: 'links', heading: evil, links: [{ label: evil, href: '/news/' }] })]), 'classic');
  html = (await get('/')).text;
  check('parts: typed text is escaped, never markup', !main(html).includes('<img src=x') && decode(main(html)).includes(evil));
  await editorPost(withParts(samples), 'cover');
  check('parts: still exactly one priority photo', ((await get('/')).text.match(/fetchpriority="high"/g) ?? []).length === 1);
  await editorPost(withParts([partBlock({ type: 'quote' }), partBlock({ type: 'gallery', heading: 'Empty' }), partBlock({ type: 'people', people: [quiet] }), partBlock({ type: 'button', heading: 'No button' }), partBlock({ type: 'quote', text: 'Hidden words' }, false)]), 'classic');
  html = (await get('/')).text;
  check('parts: a part with nothing to show (or hidden) renders nothing at all', !main(html).includes('home-part') && !html.includes('Hidden words') && !html.includes('Sample Quiet') && normalize(main(html)) === normalize(main(plain)));

  /* photo visibility */
  await editorPost(withParts([partBlock({ type: 'gallery', heading: 'In pictures', photos: [{ sha: shas[0], alt: 'One.' }, { sha: shas[1], alt: 'Two.' }] })]), 'classic');
  const media = async (s) => (await fetch(`${BASE}/home-media/${s}`)).status;
  const first = await fetch(`${BASE}/home-media/${shas[0]}`);
  check('/home-media serves a photo a shown part uses, with a short cache', first.status === 200 && /^image\//.test(first.headers.get('content-type')) && first.headers.get('cache-control') === 'public, max-age=300, must-revalidate' && (await fetch(`${BASE}/home-media/${shas[0]}`, { headers: { 'If-None-Match': first.headers.get('etag') } })).status === 304);
  check('/home-media refuses a photo no part uses, and anything that is not a hash', await media(shas[2]) === 404 && await media('..%2Fx') === 404 && await media('a'.repeat(64)) === 404);
  check('the page is cached', (await get('/')).headers.get('x-page-cache') !== null);
  const item = db.prepare('SELECT updated_at FROM library_photos WHERE sha256=?').get(shas[0]);
  let version = item?.updated_at;
  if (version === undefined) version = Number((await get(`/admin/media/${shas[0]}`, 'admin')).text.match(/name="version" value="(\d+)"/)?.[1]);
  r = await post(`/admin/media/${shas[0]}`, { action: 'hide', version: String(version), page_user: String(sessions.admin.id) });
  check('stopping a photo takes it off the home page at once', !!db.prepare('SELECT 1 FROM library_photos WHERE sha256=? AND hidden=1').get(shas[0]) && await media(shas[0]) === 404 && !(await get("/")).text.includes(`/home-media/${shas[0]}`), `${r.status} ${r.headers.get("location")}`);
  await editorPost(withParts([partBlock({ type: 'gallery', photos: [{ sha: shas[1], alt: 'Two.' }] }, false)]), 'classic');
  check('a hidden part does not serve its photo', await media(shas[1]) === 404);

  /* the editor */
  await editorPost(defaultBlocks(), 'classic');
  const version0 = saved().version;
  const cta = defaultBlocks().length - 1; // where an added part goes
  r = await editorPost(defaultBlocks(), 'classic', 'add-part:links');
  check('Add a part stages it with its fields open, saving nothing', r.status === 200 && r.text.includes('Unsaved changes') && /<details class="part-fields"[^>]* open/.test(r.text) && r.text.includes(`name="p.${cta}.type" value="links"`) && saved().version === version0, r.text.match(/name="p\.\d+\.type"[^>]*/)?.[0]);
  const bad = withParts([partBlock({ type: 'quote', heading: undefined, text: 'y'.repeat(301), by: 'Kept words' })]);
  r = await editorPost(bad, 'mosaic');
  check('a refused save says which part and limit, keeps everything typed and saves nothing', r.status === 400 && decode(r.text).includes('Quote or verse: The quote can be at most 300 characters (now 301).') && r.text.includes('y'.repeat(301)) && r.text.includes('Kept words') && /value="mosaic" checked/.test(r.text) && saved().version === version0);
  r = await editorPost(withParts([partBlock({ type: 'quote', text: 'Stale words' })]), 'classic', 'save', { version: 0 });
  check('a stale version is 409 and keeps the typed part', r.status === 409 && r.text.includes('Stale words') && saved().version === version0);
  r = await editorPost(withParts([partBlock({ type: 'quote', text: 'Shared computer' })]), 'classic', 'save', { page_user: sessions.editor.id });
  check('someone else signed in on this computer saves nothing', r.status === 409 && r.text.includes('Shared computer') && saved().version === version0);
  for (const role of ['editor', 'contributor']) check(`${role}: the editor and its preview are refused`, (await editorPost(defaultBlocks(), 'classic', 'save', {}, role)).status === 403 && (await editorPost(defaultBlocks(), 'classic', 'preview', {}, role, BASE, '/admin/homepage/preview')).status === 403);
  const two = withParts([partBlock({ type: 'quote', text: 'First' }), partBlock({ type: 'quote', text: 'Second' })]);
  r = await editorPost(two, 'classic', `up:${cta + 1}`);
  check('Move up moves the part with its words and keeps focus on it', r.status === 200 && r.text.indexOf('>Second</textarea>') < r.text.indexOf('>First</textarea>') && r.text.includes(`data-focus="act-${two[cta + 1].key}-up"`));
  r = await editorPost(two, 'classic', `remove:${cta}`);
  check('Remove takes a part off the staged layout', r.status === 200 && !r.text.includes('>First</textarea>') && r.text.includes('>Second</textarea>'));
  const gallery = withParts([partBlock({ type: 'gallery' })]);
  r = await editorPost(gallery, 'classic', `pick:${cta}:0`);
  const offered = [...r.text.matchAll(new RegExp(`value="use:${cta}:0:([0-9a-f]{64})"`, 'g'))].map((m) => m[1]);
  check('Choose a photo lists the library without script, never a stopped photo', r.status === 200 && offered.length > 3 && !offered.includes(shas[0]));
  r = await editorPost(gallery, 'classic', `use:${cta}:0:${offered[0]}`);
  check('choosing one stages it with a description to check', r.status === 200 && r.text.includes(`name="p.${cta}.sha.0" value="${offered[0]}"`) && new RegExp(`name="p\\.${cta}\\.alt\\.0" value="[^"]+"`).test(r.text) && saved().version === version0);
  r = await editorPost(gallery, 'classic', 'save', { [`p.${cta}.type`]: 'video' });
  check('a forged part type is refused, not a server error', r.status === 400 && r.text.includes('could not be read') && saved().version === version0, `${r.status}`);
  r = await editorPost(gallery, 'classic', `use:${cta}:0:${shas[0]}`);
  check('a stopped photo can’t be chosen by hand either', r.status === 400 && r.text.includes('no longer in the library'));
  r = await editorPost(withParts(PART_SAMPLES(shas.slice(1), author).map((p) => partBlock(p))), 'split', 'preview', {}, 'admin', BASE, '/admin/homepage/preview');
  check('Preview shows the staged design and parts, links home.css and saves nothing', r.status === 200 && r.text.includes('data-design="split"') && r.text.includes('home-part part-faq') && r.text.includes('/site-design/home.css') && r.text.includes(`/api/admin/media/${shas[1]}`) && saved().version === version0 && r.headers.get('cache-control') === 'no-store');
  await editorPost(withParts([partBlock({ type: 'quote', text: 'Audit words' })]), 'headline');
  const entry = db.prepare("SELECT detail FROM audit_log WHERE action='homepage.update' ORDER BY id DESC").get().detail;
  check('the audit entry holds counts and names only', JSON.parse(entry).parts === 1 && JSON.parse(entry).design === 'headline' && !entry.includes('Audit words'));

  /* a design and a part from a newer version */
  const stored = savedBlocks(); stored.splice(2, 0, { key: 'part-fromlater', visible: true, part: { type: 'video', url: 'https://example.org/v' } });
  db.prepare("UPDATE homepage_layout SET blocks=?, design='hologram' WHERE id=1").run(JSON.stringify(stored));
  await editorPost(defaultBlocks(), 'classic', 'reset'); // staged only
  r = await get('/admin/homepage', 'admin');
  html = (await get('/')).text;
  check('an unknown design and part read as Classic and nothing', r.text.includes('design from a newer version') && /value="classic"[^>]*checked/.test(r.text) && !html.includes('example.org/v') && !html.includes('data-design'));
  await editorPost(readableHomepageBlocks(savedBlocks()), null);
  check('and a save keeps both', saved().design === 'hologram' && savedBlocks().some((b) => b.key === 'part-fromlater'));

  /* 0, 1, 2, 3 stories; no photos; very long titles */
  const all = db.prepare('SELECT id FROM stories ORDER BY published_at DESC').all().map((x) => x.id);
  const title = 'A very long made-up headline about the sample congregation gathering to repair the roof, repaint every classroom and plant an orchard together before the first frost arrives';
  db.prepare("UPDATE stories SET title=?, rev=rev+1").run(title);
  db.prepare("UPDATE stories SET image=NULL, image_alt=NULL, rev=rev+1 WHERE slug='sample-panel' OR slug='sample-story'").run();
  for (const count of [0, 1, 2, 3, 4]) {
    db.prepare("UPDATE stories SET status='unpublished', rev=rev+1").run();
    for (const id of all.slice(0, count)) db.prepare("UPDATE stories SET status='live', rev=rev+1 WHERE id=?").run(id);
    for (const design of DESIGNS) {
      const res = await editorPost(defaultBlocks(), design);
      const page = await get('/');
      const missing = storiesIn(page.text);
      assert.ok(res.status === 200 && page.status === 200 && (count === 0 || missing.length > 0) && (page.text.match(/fetchpriority="high"/g) ?? []).length <= 1, `${design} with ${count} stories: ${page.status} ${missing.length}`);
    }
    check(`every design works with ${count} stories, long titles and photos missing`, true);
  }
  db.prepare("UPDATE stories SET status='live', rev=rev+1").run();

  /* the previous release */
  const oldRoot = process.env.OLD_ROOT;
  if (!oldRoot) { console.log('SKIPPED: the previous release reading and saving the home page layout (set OLD_ROOT).'); return; }
  await editorPost(withParts([partBlock({ type: 'quote', text: 'Words only the new release shows' }), partBlock({ type: 'faq', questions: [{ q: 'Sample?', a: 'Yes.' }] })]), 'mosaic');
  const before = savedBlocks();
  await stop(server);
  const old = start(oldRoot, PORT + 1, HOME, 'previous'); check('the previous release starts on the newer database', await old.ready);
  let page = await get('/', null, {}, OLD);
  check('it shows its home page without the parts, as Classic', page.status === 200 && !page.text.includes('Words only the new release shows') && page.text.includes('aria-label="Top stories"') && !page.text.includes('data-design'));
  check('its editor opens', (await get('/admin/homepage', 'admin', {}, OLD)).status === 200);
  const known = before.filter((b) => !b.part);
  const reordered = [known[1], known[0], ...known.slice(2)];
  const res = await editorPost(reordered, 'cover', 'save', {}, 'admin', OLD);
  check('it saves the layout', res.status === 200 && saved().design === 'cover', `${res.status} ${res.text.match(/role="alert">([^<]*)/)?.[1]}`);
  check('and both parts are still stored, unchanged', JSON.stringify(savedBlocks().filter((b) => b.part)) === JSON.stringify(before.filter((b) => b.part)), JSON.stringify(savedBlocks().map((b) => b.key)));
  await stop(old);
  const again = start(ROOT, PORT, HOME, 'upgraded again'); await again.ready;
  page = await get('/');
  check('upgraded again: the parts are back on the page', page.text.includes('Words only the new release shows') && page.text.includes('Sample?'));
  await stop(again);
}

async function homeLooks({ author, shas }) {
  const SHOTS = process.env.SHOTS; if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const AXE = process.env.AXE_JS && fs.existsSync(process.env.AXE_JS) ? fs.readFileSync(process.env.AXE_JS, 'utf8') : null;
  const SETS = ['bold', 'warm', 'modern'].map((k) => STYLE_SETS.find((s) => s.key === k));
  const faults = [], low = new Map(); let pieces = 0;
  const note = (hits, where) => { for (const h of hits) { pieces++; if (h.value < h.min - 0.005) low.set(`${h.kind}: ${h.what.replace(/".*?" /, '')}`, `${where} ${h.value.toFixed(2)} of ${h.min}: ${h.what}`); } };
  const ctx = await context(); const p = await ctx.newPage(); const cdp = await ctx.newCDPSession(p);
  await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
  const check390 = async (where) => {
    for (const width of [360, 390, 768, 1024, 1280]) {
      await p.setViewportSize({ width, height: 900 });
      for (const f of await p.evaluate(layoutFaults)) faults.push(`${where} ${width}: ${f}`);
      const wide = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1 ? [...document.querySelectorAll('#main *')].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1).slice(0, 4).map((e) => `${e.tagName}.${e.className} ${Math.round(e.getBoundingClientRect().right)}`) : []);
      if (wide.length) faults.push(`${where} ${width}: wide: ${wide.join(' | ')}`);
      const small = await p.evaluate(() => [...document.querySelectorAll('.top-stories a, .home-part :is(a, summary)')].filter((e) => e.checkVisibility() && !e.closest('.part-prose, .print-cover') && e.getBoundingClientRect().height < 43.5 && !e.matches('.card')).map((e) => e.textContent.trim().slice(0, 40)));
      if (small.length) faults.push(`${where} ${width}: under 44px: ${small.join(' | ')}`);
      const cut = await p.evaluate(() => [...document.querySelectorAll('.top-stories :is(h2, h3), .home-part :is(h2, p, a)')].filter((e) => e.checkVisibility() && !e.matches('.sr-only') && getComputedStyle(e).display !== 'inline' && (e.scrollWidth > e.clientWidth + 2 || [...e.parentElement.getClientRects()].some((r) => e.getBoundingClientRect().bottom > r.bottom + 3 && getComputedStyle(e.parentElement).overflow !== 'visible'))).map((e) => e.textContent.trim().slice(0, 40)));
      if (cut.length) faults.push(`${where} ${width}: cut: ${cut.join(' | ')}`);
    }
    await p.setViewportSize({ width: 1280, height: 900 });
  };
  const open = async () => { await p.goto(BASE + '/', { waitUntil: 'networkidle' }); await p.evaluate(async () => { for (const i of document.images) i.loading = 'eager'; await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); }); };
  const themesAndStates = async (where) => {
    for (const theme of THEME_KEYS) {
      await setAttrs(p, theme === 'current' ? {} : { 'data-theme': theme });
      for (const s of ['rest', 'hover', 'focus']) note(await audited(p, cdp, s), `${where} ${theme} ${s}`);
    }
    await setAttrs(p, {});
  };
  /** The same led by a photo (headlines over photos), on a computer and a phone, with and without section colors. */
  const photoLed = async (where) => {
    db.prepare("UPDATE stories SET featured=1, rev=rev+1 WHERE slug IN ('sample-story','sample-youth','sample-schools')").run();
    await editorPost(defaultBlocks(), where);
    for (const width of [1280, 390]) {
      await p.setViewportSize({ width, height: 900 }); await open();
      for (const theme of THEME_KEYS) for (const accents of [false, true]) {
        await setAttrs(p, { ...(theme === 'current' ? {} : { 'data-theme': theme }), ...(accents ? { 'data-section-accents': 'on' } : {}) });
        for (const s of ['rest', 'focus']) note(await audited(p, cdp, s), `${where} led by a photo ${width} ${theme}${accents ? ' accents' : ''} ${s}`);
      }
      await setAttrs(p, {});
      if (SHOTS && width === 390) await p.locator('.top-stories').screenshot({ path: path.join(SHOTS, `photo-led-${where}-390.png`), animations: 'disabled' });
    }
    // and led by a story with no photo (one with a photo is preferred, so none has one)
    const lead = db.prepare('SELECT id, image FROM stories').all();
    db.prepare('UPDATE stories SET image=NULL, rev=rev+1').run();
    await editorPost(defaultBlocks(), where); await open();
    if (!await p.locator('.card.lead.without-photo').count()) faults.push(`${where}: no lead without a photo to look at`);
    for (const theme of THEME_KEYS) for (const accents of [false, true]) {
      await setAttrs(p, { ...(theme === 'current' ? {} : { 'data-theme': theme }), ...(accents ? { 'data-section-accents': 'on' } : {}) });
      for (const s of ['rest', 'focus']) note(await audited(p, cdp, s), `${where} led without a photo 390 ${theme}${accents ? ' accents' : ''} ${s}`);
    }
    await setAttrs(p, {});
    for (const r of lead) db.prepare('UPDATE stories SET image=?, rev=rev+1 WHERE id=?').run(r.image, r.id);
    await p.setViewportSize({ width: 1280, height: 900 });
    db.prepare("UPDATE stories SET featured=0, rev=rev+1 WHERE slug IN ('sample-story','sample-youth','sample-schools')").run();
    await editorPost(defaultBlocks(), where); await open();
  };
  const pictures = async (name, clip) => {
    if (!SHOTS) return;
    for (const width of [1280, 390]) {
      await p.setViewportSize({ width, height: 900 });
      await p.evaluate(() => document.fonts.ready);
      const target = clip ? p.locator(clip).first() : null;
      if (target) await target.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), animations: 'disabled' });
      else await p.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), animations: 'disabled', fullPage: true, clip: { x: 0, y: 0, width, height: width === 390 ? 1900 : 1500 } });
    }
    await p.setViewportSize({ width: 1280, height: 900 });
  };
  const cross = async (file) => { await p.locator('.top-stories').evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 24)); await p.screenshot({ path: path.join(SHOTS, file), animations: 'disabled' }); };
  const LOOKS = [['today', {}], ...SETS.map((s) => [s.key, s.design])];
  for (const [look, design] of LOOKS) {
    await save(design);
    for (const layout of DESIGNS) {
      if (look !== 'today' && !NEW_DESIGNS.includes(layout)) continue;
      await editorPost(defaultBlocks(), layout);
      await open();
      await check390(`${layout}/${look}`);
      note(await p.evaluate(audit, { state: null }), `${layout}/${look}`);
      if (look === 'today' && NEW_DESIGNS.includes(layout)) { await themesAndStates(layout); await photoLed(layout); }
      if (AXE && look === 'today') { await p.addScriptTag({ content: AXE }); for (const v of await p.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'] })).violations.map((v) => ({ id: v.id, at: v.nodes.map((n) => n.target.join(' ')).filter((t) => !(v.id === 'label-content-name-mismatch' && t === '.featured-link')) })).filter((v) => v.at.length).map((v) => `${v.id}: ${v.at.slice(0, 2).join(', ')}`))) faults.push(`${layout}: axe ${v}`); }
      if (look === 'today' && SHOTS) {
        // Pictures of the Top stories block alone: once led by a flyer (the newest item here), once by a photo.
        const top = defaultBlocks().map((b) => ({ ...b, visible: b.key === 'hero' }));
        await editorPost(top, layout); await open(); await pictures(`flyer-${layout}`);
        db.prepare("UPDATE stories SET featured=1, rev=rev+1 WHERE slug='sample-story'").run();
        await editorPost(top, layout); await open(); await pictures(`layout-${layout}`);
        db.prepare("UPDATE stories SET featured=0, rev=rev+1 WHERE slug='sample-story'").run();
      }
      else if (look !== 'today' && ['mosaic', 'screen', 'split'].includes(layout) && SHOTS) { db.prepare("UPDATE stories SET featured=1, rev=rev+1 WHERE slug='sample-story'").run(); await editorPost(defaultBlocks(), layout); await open(); await cross(`cross-${layout}-${look}-1280.png`); db.prepare("UPDATE stories SET featured=0, rev=rev+1 WHERE slug='sample-story'").run(); }
    }
    const parts = PART_SAMPLES(shas, author).map((x) => partBlock(x));
    const only = [...parts, ...defaultBlocks().map((b) => ({ ...b, visible: false }))];
    await editorPost(only, 'classic');
    await open();
    await p.evaluate(() => { for (const d of document.querySelectorAll('.part-qa details')) d.open = true; });
    await check390(`parts/${look}`);
    note(await p.evaluate(audit, { state: null }), `parts/${look}`);
    if (look === 'today') {
      await themesAndStates('parts');
      if (AXE) { await p.addScriptTag({ content: AXE }); for (const v of await p.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'] })).violations.map((v) => `${v.id}: ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(', ')}`))) faults.push(`parts: axe ${v}`); }
      for (const t of PLAIN_TYPES) await pictures(`part-${t}`, `.part-${t}`);
    } else if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `cross-parts-${look}-1280.png`), animations: 'disabled', fullPage: true });
  }
  await save({});
  check('no sideways scrolling, overlapping or cut words and no control under 44px at 360, 390, 768, 1024 and 1280px', !faults.length, [...new Set(faults)].slice(0, 40).join('\n     '));
  check(`text 4.5:1 or more (3:1 large) and controls 3:1 across every theme, at rest, hovered and focused (${pieces} painted pieces)`, !low.size, [...low.values()].slice(0, 30).join('\n     '));

  /* the header fix: centered, the Submit button has room under the logo */
  await save({ header: 'center' });
  await p.goto(BASE + '/', { waitUntil: 'networkidle' });
  const gap = await p.evaluate(() => { const logo = document.querySelector('.site-header .brand').getBoundingClientRect(); const b = document.querySelector('.site-header .header-submit').getBoundingClientRect(); return b.top - logo.bottom; });
  check('centered header: 10 to 14px between the logo and the Submit button', gap >= 10 && gap <= 14, `${gap}px`);
  await save({});

  /* the editor screen */
  const parts = PART_SAMPLES(shas, author).map((x) => partBlock(x));
  await editorPost(withParts(parts), 'mosaic');
  const bad = [];
  for (const [width, dark] of [[1280, false], [1280, true], [390, false], [360, false]]) {
    if (dark) db.prepare("UPDATE users SET color_scheme='dark', new_dashboard=1 WHERE id=?").run(sessions.admin.id);
    const c = await context({ viewport: { width, height: 900 } }, 'admin'); const q = await c.newPage();
    await q.goto(BASE + '/admin/homepage', { waitUntil: 'networkidle' });
    await q.evaluate(() => { for (const d of document.querySelectorAll('details.part-fields, details.homepage-parts')) d.open = true; });
    const broken = await q.evaluate(async () => { const all = [...document.querySelectorAll('.pf-photo img')]; for (const i of all) i.loading = 'eager'; await Promise.all(all.map((i) => i.decode().catch(() => {}))); return all.length ? all.filter((i) => !i.naturalWidth).length : -1; });
    if (broken) bad.push(`${width}: ${broken} photo thumbnails did not load`);
    const extra = await q.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (extra > 1) bad.push(`${width}: ${extra}px sideways`);
    // A mouse on a wide window gets the smaller scale of issue #349 (32px); touch, phones and narrow windows keep 44px.
    const tiny = await q.evaluate(() => [...document.querySelectorAll('.homepage-editor :is(button, summary, input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, textarea, label:has(input[type=checkbox]))')].filter((e) => e.checkVisibility() && e.getBoundingClientRect().height < (document.body.classList.contains('nd') && matchMedia('(min-width: 1024px) and (pointer: fine)').matches ? 31.5 : 43.5)).map((e) => e.outerHTML.slice(0, 60)));
    if (tiny.length) bad.push(`${width}: under 44px: ${tiny.slice(0, 5).join(' ')}`);
    if (AXE) { await q.addScriptTag({ content: AXE }); for (const v of await q.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'] })).violations.map((v) => `${v.id}: ${v.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(', ')}`))) bad.push(`${width}${dark ? ' dark' : ''}: axe ${v}`); }
    if (SHOTS && width !== 360) await q.screenshot({ path: path.join(SHOTS, `editor-${width}${dark ? '-dark' : ''}.png`), fullPage: true, animations: 'disabled' });
    if (width === 390 && !dark) {
      await q.locator('button[value^="down:"]').first().focus();
      const label = await q.locator('button[value^="down:"]').first().getAttribute('id');
      await Promise.all([q.waitForNavigation({ waitUntil: 'networkidle' }), q.keyboard.press('Enter')]);
      check('keyboard: moving a block keeps focus on the moved row', await q.evaluate(() => document.activeElement?.id) === label, `${label} / ${await q.evaluate(() => document.activeElement?.id)}`);
      await q.locator('button[value="add-part:quote"]').evaluate((b) => { b.closest('details').open = true; });
      await Promise.all([q.waitForNavigation({ waitUntil: 'networkidle' }), q.locator('button[value="add-part:quote"]').click()]);
      check('adding a part puts focus in its first field', await q.evaluate(() => document.activeElement?.getAttribute('name')?.endsWith('.text')));
    }
    await c.close();
    if (dark) db.prepare("UPDATE users SET color_scheme='device', new_dashboard=0 WHERE id=?").run(sessions.admin.id);
  }
  check(`the editor at 1280 (light and dark), 390 and 360px: nothing sideways, targets large enough (32px with a mouse on a wide window, else 44px)${AXE ? ', axe clean' : ''}`, !bad.length, bad.join('\n     '));
  await ctx.close();
}

try {
  design: if (want('design')) {
  /* ===== the rules ===== */
  check('today’s look is nothing: no attribute, no stylesheet, no stamp', JSON.stringify(designAttrs({})) === '{}' && JSON.stringify(designAttrs(undefined)) === '{}' && !designStylesheets({}).length && designHead('<head></head>', {}) === '<head></head>' && JSON.stringify(appearanceAttrs({ theme: 'current', sectionAccents: false })) === '{}' && stampHtml('<html lang="en">', { theme: 'current', sectionAccents: false, design: {} }) === null && designJson({}, {}) === '' && setOf({}) === 'today');
  check('every choice has today’s look as one option, and each option a plain name', DESIGN_FIELDS.every((f) => f.options.some(([v]) => v === '') && f.options.length > (f.group === 'motion' ? 1 : 2) && f.options.every(([, words]) => words)));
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
  // Read each address as a browser would, from the stylesheet's own folder (today.css sits one folder above the others).
  const lost = everyCss.flatMap((f) => [...read(`public/site-design/${f}`).matchAll(/url\(\s*['"]?([^'")]+)/g)].map((m) => m[1]).filter((u) => !u.startsWith('data:') && !u.startsWith('#'))
    .filter((u) => !fs.existsSync(path.join(ROOT, 'public', new URL(u, `http://site/site-design/${f}`).pathname))).map((u) => `${f}: ${u}`));
  check('every address in a design stylesheet leads to a file', !lost.length, `${lost.length} lead nowhere, such as ${lost.slice(0, 3).join(', ')}`);
  check('every license is the SIL Open Font License', fs.readdirSync(path.join(ROOT, FONTS, 'licenses')).every((f) => /Open Font License/i.test(read(`${FONTS}/licenses/${f}`))));

  /* ===== servers ===== */
  const playwright = findPlaywright('the design checks');
  if (!playwright) break design;
  const { chromium } = playwright;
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
    check(`the settings screen at 1280 and 390 (light, and dark on the new dashboard) and 360px: nothing sideways, targets large enough (32px with a mouse on a wide window, else 44px)${AXE ? ', axe clean' : ''}`, !faults.length, faults.join('\n     '));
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
  if (db?.isOpen) db.close();
  for (const s of servers) await stop(s);
  }
  if (want('home') || want('layouts') || want('editor')) await homeGroups();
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
