#!/usr/bin/env node
// Dark mode for the new dashboard (issue #298), against the BUILT server: the choice (Device, Light, Dark) is each person's
// own and saved by a plain form; every screen in the dark is readable (contrast of text, fields, buttons, icons and focus
// outlines, measured against what is really behind them) with no light panel left; the admin styles hold no color that
// has no dark value; light pages are what they were. Throwaway DATA_DIR, synthetic data only, no network.
//   npm run build
//   node scripts/test-dark-mode.mjs      # from the repo root; PORT (default 20300, and PORT+1 for the earlier release)
// BASE_REF (default origin/main) is the release light pages are compared with; BASE_ROOT uses an already built checkout.
// Needs Playwright: PLAYWRIGHT_ROOT (default /opt/node-tools), CHROMIUM_PATH. SHOTS=<folder> saves screenshots.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { deflateSync } from 'node:zlib';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 20300);
const BASE = `http://localhost:${PORT}`;
const OLD = `http://localhost:${PORT + 1}`;
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-dark-'));
const dataDir = path.join(scratch, 'data');
let passes = 0, fails = 0, db, browser;
const servers = [], logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const add = (sql, ...a) => Number(run(sql, ...a).lastInsertRowid);
const sha = (v) => createHash('sha256').update(v).digest('hex');

// ---------- people and made-up content ----------
const P = {}, D = {};
const DAY = 86400000;
function person(key, { role = 'editor', access = 'contributor', fresh = true, scheme = null } = {}) {
  const now = Date.now();
  const id = add('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at, new_dashboard) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', `${key}@synthetic.invalid`, `Synthetic ${key}`, role, access, 'active', now, now, now, fresh ? 1 : 0);
  if (scheme) run('UPDATE users SET color_scheme = ? WHERE id = ?', scheme, id);
  const token = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', sha(token), id, now, now, now + DAY, now);
  P[key] = { id, token };
}
const BODY = 'A made-up sample paragraph, long enough to be read and published by the checks.\n\nA second made-up paragraph with a [link](https://example.org).';
let stamp = 1_700_000_000_000;
function draft(title, o = {}) {
  const { s = 'news', source = 'editor', review = 'submitted', status = 'new', by = null, body = BODY, blocks = null, kind = null, when = '', publishAt = null, error = null, assignee = null } = o;
  stamp += 1000;
  return add(`INSERT INTO drafts (status, source, title, dek, section, area, body, author, date, review_state, created_at, created_by, updated_at, story_blocks, announcement, publish_at, publish_at_by, publish_error, assignee_id, due_date, featured)
    VALUES (?, ?, ?, 'A made-up summary.', ?, ?, ?, 'Synthetic Author', '2026-03-01', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    status, source, title, s, s === 'news' ? 'conference' : s === 'youth' ? 'youth' : '', body, review, stamp, by, stamp, blocks ? JSON.stringify(blocks) : '[]',
    kind ? JSON.stringify({ kind, eventDate: when, location: 'A made-up hall', links: [], videoUrl: '' }) : null, publishAt, publishAt ? P.dark.id : null, error, assignee, assignee ? '2026-01-05' : null);
}
function story(slug, title, extra = {}) {
  run(`INSERT INTO stories (slug, title, dek, section, area, author, church, date, body, featured, draft, status, source, published_at, updated_at, announcement) VALUES (?, ?, 'A made-up summary.', 'news', 'conference', 'Synthetic Author', 'Synthetic Oak Church', '2026-01-02', 'Made up.', ?, 0, 'live', 'editor', 1, 1, ?)`, slug, title, extra.featured ? 1 : 0, extra.announcement ? JSON.stringify(extra.announcement) : null);
}
const chicago = (offset) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(Date.now() + offset * DAY);
function seed() {
  db = openDatabase(dataDir);
  runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations')));
  run('INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, 1)', 'git_adopted_at', '1');
  person('device', { role: 'admin', access: 'full' });
  person('light', { role: 'admin', access: 'full', scheme: 'light' });
  person('dark', { role: 'admin', access: 'full', scheme: 'dark' });
  person('writer');
  person('current', { role: 'admin', access: 'full', fresh: false, scheme: 'dark' });
  const now = Date.now();
  run('INSERT INTO newsletter_issues(number,date,title,created_at,updated_at) VALUES(5,?,?,1,1)', '2026-09-01', 'Synthetic issue');
  D.author = add("INSERT INTO authors (slug, name, visible, created_at, updated_at) VALUES ('synthetic-author', 'Synthetic Author', 1, ?, ?)", now, now);
  D.church = add("INSERT INTO churches (slug, name, visible, created_at, updated_at) VALUES ('synthetic-oak', 'Synthetic Oak Church', 1, ?, ?)", now, now);
  D.topic = add("INSERT INTO topics (slug, name, name_key, created_at, updated_at) VALUES ('synthetic-topic', 'Synthetic topic', 'synthetic topic', ?, ?)", now, now);
  add("INSERT INTO series (slug, name, name_key, created_at, updated_at) VALUES ('synthetic-series', 'Synthetic series', 'synthetic series', ?, ?)", now, now);
  D.story = draft('Synthetic story in progress', { review: 'draft', by: P.dark.id });
  run(`UPDATE drafts SET key_points = '["A made-up point"]', newsletter_issue = 5, assignee_id = ?, due_date = '2026-01-05' WHERE id = ?`, P.dark.id, D.story);
  D.waiting = draft('Synthetic story waiting for review', { source: 'form' });
  D.modules = draft('Synthetic module story', { body: 'Made-up module words.', blocks: [{ id: 'a1', type: 'heading', text: 'A made-up heading', level: 2 }, { id: 'a2', type: 'text', text: 'Made-up module words.' }, { id: 'a3', type: 'quote', text: 'A made-up quote.', attribution: 'Synthetic Person' }, { id: 'a4', type: 'divider' }] });
  draft('Synthetic scheduled soon', { publishAt: now + 2 * DAY });
  draft('Synthetic schedule failed', { publishAt: now - 3600000, error: 'save_failed' });
  draft('Synthetic opened story', { status: 'in_review' });
  draft('Synthetic changes asked', { review: 'changes', by: P.writer.id });
  draft('Synthetic approved', { review: 'approved' });
  draft('Synthetic rejected', { status: 'rejected' });
  draft('Synthetic event waiting', { kind: 'event', when: chicago(12) });
  draft('Synthetic announcement waiting', { kind: 'announcement' });
  story('synthetic-live', 'Synthetic live story', { featured: true });
  story('synthetic-live-event', 'Synthetic live event', { announcement: { kind: 'event', eventDate: chicago(6), location: '', links: [], videoUrl: '' } });
  run('INSERT INTO draft_notes (draft_id, author_id, body, created_at) VALUES (?, ?, ?, ?)', D.story, P.dark.id, 'A made-up working note.', now);
}
function png(w, h) {
  const table = Array.from({ length: 256 }, (_, v) => { for (let i = 0; i < 8; i++) v = v & 1 ? 0xedb88320 ^ v >>> 1 : v >>> 1; return v >>> 0; });
  const chunk = (type, bytes) => {
    const data = Buffer.concat([Buffer.from(type), bytes]); let crc = 0xffffffff;
    for (const b of data) crc = table[(crc ^ b) & 255] ^ crc >>> 8;
    const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length); const sum = Buffer.alloc(4); sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([size, data, sum]);
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const pixels = Buffer.alloc((w * 3 + 1) * h, 150); for (let y = 0; y < h; y++) pixels[y * (w * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

// ---------- servers and requests ----------
async function start(root, port, dir) {
  const s = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dir, SITE_URL: `http://localhost:${port}`, AUTH_SECRET: 'synthetic-dark-mode-' + 's'.repeat(40), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', SCHEDULE_CHECK_MS: '3600000', PHOTO_TWINS_DELAY_MS: '3600000', NO_PROXY: 'localhost,127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.push(s);
  s.stdout.on('data', (d) => logs.push(String(d)));
  s.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { await fetch(`http://localhost:${port}/admin/login`); return true; } catch { await sleep(200); } }
  return false;
}
async function req(who, method, url, body, { origin, base = BASE } = {}) {
  const h = who ? { Cookie: `__Host-imc_session=${P[who].token}` } : {};
  h.Accept = 'text/html';
  if (method !== 'GET') h.Origin = origin ?? base;
  if (body && !(body instanceof FormData)) { body = new URLSearchParams(body); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(base + url, { method, headers: h, body, redirect: 'manual' });
  return { status: res.status, text: await res.text(), loc: res.headers.get('location') ?? '' };
}
const get = (who, url, o) => req(who, 'GET', url, undefined, o);
async function open(who, { os: scheme = 'light', width = 1280, base = BASE, js = true, height = 900 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, javaScriptEnabled: js, reducedMotion: 'reduce', ignoreHTTPSErrors: true });
  if (who) await context.addCookies([{ name: '__Host-imc_session', value: P[who].token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
  const page = await context.newPage();
  page.go = async (url) => { const r = await page.goto(base + url, { waitUntil: 'load' }); await page.evaluate(() => document.fonts.ready); return r; };
  return page;
}

// ---------- what is on the page ----------
// Runs in the page. Returns what misses: text under 4.5:1 (large 3:1, disabled 3:1), a field or bordered button that
// does not show (3:1), an icon under 3:1, and in the dark any large light surface outside what shows the public site.
const audit = ({ only = null, panels = true } = {}) => {
  const KEEP = 'iframe, .design-wire, .theme-sample, .accent-samples, .totp-qr, .cv-page, .sb-focal-marker, video, img';
  const FRAMED = '.rv-text, .rv-announced';
  const parse = (v) => {
    let m = /^rgba?\(([^)]+)\)/.exec(v); if (m) { const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; }
    m = /^color\(srgb ([^)]+)\)/.exec(v); if (m) { const p = m[1].split(/[ \/]+/).filter(Boolean).map(Number); return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1]; }
    return [0, 0, 0, 0];
  };
  const over = (top, under) => top.slice(0, 3).map((c, i) => c * top[3] + under[i] * (1 - top[3])).concat(1);
  const lum = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
  const dark = getComputedStyle(document.documentElement).colorScheme === 'dark';
  const bgOf = (el) => {
    const stack = [];
    for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c[3] > 0) stack.push(c); if (c[3] === 1) break; }
    return stack.reverse().reduce((under, c) => over(c, under), dark ? [18, 18, 18, 1] : [255, 255, 255, 1]);
  };
  const faded = (el) => { let o = 1; for (let e = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; };
  const name = (el) => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${[...el.classList].slice(0, 3).map((c) => '.' + c).join('')} in ${el.parentElement?.closest('[class],[id]')?.getAttribute('class') ?? ''} "${(el.textContent || el.getAttribute('aria-label') || el.name || '').trim().slice(0, 30)}"`;
  const seen = (el) => {
    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2 && r.right > 0 && r.bottom + window.scrollY > 0;
  };
  const out = [];
  const miss = (kind, el, got, need) => out.push(`${kind} ${got.toFixed(2)}<${need} ${name(el)}`);
  for (const el of only ? document.querySelectorAll(only) : document.querySelectorAll('body *')) {
    if (el.closest(KEEP) || !seen(el) || (el.tagName === 'OPTION')) continue;
    const s = getComputedStyle(el), tag = el.tagName, off = !!el.closest(':disabled, [aria-disabled="true"]');
    const bg = bgOf(el), op = faded(el);
    const paint = (v, under = bg) => { const c = parse(v); c[3] *= op; return over(c, under); };
    const field = (tag === 'INPUT' && !['checkbox', 'radio', 'range', 'color', 'hidden', 'file', 'submit', 'button'].includes(el.type)) || tag === 'TEXTAREA' || tag === 'SELECT';
    const words = field ? (el.value || el.placeholder) : [...el.childNodes].some((n) => n.nodeType === 3 && /[\p{L}\p{N}]/u.test(n.textContent));
    if (words && !el.closest('svg')) {
      const size = parseFloat(s.fontSize), large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
      const need = off || large ? 3 : 4.5;
      const colour = field && !el.value ? getComputedStyle(el, '::placeholder').color : s.color;
      const got = ratio(paint(colour), bg);
      if (got < need) miss('text', el, got, need);
    }
    if (tag === 'svg' && !el.closest('.design-wire')) { const got = ratio(paint(s.color), bg); if (got < 3 && !off) miss('icon', el, got, 3); }
    // Fields always need an edge or a fill that shows; a button or link that draws a border needs one that shows.
    const edged = parseFloat(s.borderTopWidth) > 0 && parseFloat(s.borderLeftWidth) > 0 && s.borderTopStyle !== 'none' && parse(s.borderTopColor)[3] > 0;
    if (dark && !off && !el.closest(FRAMED) && (field || (edged && (tag === 'BUTTON' || el.classList.contains('cms-btn'))))) {
      const outer = el.parentElement ? bgOf(el.parentElement) : bg;
      const got = Math.max(edged ? ratio(paint(s.borderTopColor, outer), outer) : 1, parse(s.backgroundColor)[3] ? ratio(bg, outer) : 1);
      if (got < 3) miss('edge', el, got, 3);
    }
    if (dark && panels && !el.closest(FRAMED)) {
      const c = parse(s.backgroundColor), r = el.getBoundingClientRect(), area = r.width * r.height, light = lum(bg);
      if (c[3] > .5 && ((light > .7 && area > 600) || (light > .3 && area > 30000))) out.push(`light panel ${light.toFixed(2)} ${Math.round(r.width)}x${Math.round(r.height)} ${name(el)}`);
    }
  }
  return out;
};
/** Focus each kind of control from the keyboard's side, and measure its outline against what it is drawn on. */
async function focusMisses(page) {
  const picked = await page.evaluate(() => {
    const kinds = new Map();
    for (const el of document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex="0"]')) {
      const open = document.querySelector('dialog[open]');
      if (el.disabled || (open && !open.contains(el)) || el.closest('iframe, .theme-sample') || !el.checkVisibility({ checkVisibilityCSS: true }) || el.getBoundingClientRect().width < 3) continue;
      const k = `${el.tagName}.${el.className} ${el.parentElement?.className}`;
      if (!kinds.has(k)) kinds.set(k, el);
    }
    return [...kinds.values()].slice(0, 50).map((el, i) => { el.dataset.probe = String(i); return i; });
  });
  const out = [];
  await page.keyboard.press('Shift');
  for (const i of picked) {
    const got = await page.evaluate((i) => {
      const el = document.querySelector(`[data-probe="${i}"]`);
      el.focus({ focusVisible: true, preventScroll: true });
      if (document.activeElement !== el) return null;
      const parse = (v) => (/\(([^)]+)\)/.exec(v)?.[1] ?? '0 0 0 0').replace('srgb ', '').split(/[ ,\/]+/).filter(Boolean).map(Number).map((n, i) => (v.startsWith('color(') && i < 3 ? n * 255 : n));
      const lum = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
      const bgOf = (e) => { for (; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if ((c[3] ?? 1) > .9) return c; } return [255, 255, 255]; };
      // Some controls show focus on their label or card instead.
      for (const at of [el, el.closest('label'), el.nextElementSibling]) {
        if (!at) continue;
        const s = getComputedStyle(at);
        if (s.outlineStyle === 'none' || parseFloat(s.outlineWidth) === 0) continue;
        const under = bgOf(parseFloat(s.outlineOffset) < 0 ? at : at.parentElement);
        const [x, y] = [lum(parse(s.outlineColor)), lum(under)].sort((a, b) => b - a);
        const r = (x + .05) / (y + .05);
        return r < 3 ? `focus ${r.toFixed(2)}<3 ${el.tagName}.${el.className} ${el.textContent.trim().slice(0, 30)}` : null;
      }
      return null;
    }, i);
    if (got) out.push(got);
  }
  return out;
}
/** The same controls under the pointer. */
async function hoverMisses(page) {
  const n = await page.evaluate(() => {
    const kinds = new Map();
    for (const el of document.querySelectorAll('a[href], button, summary')) {
      el.removeAttribute('data-probe');
      if (el.disabled || !el.checkVisibility({ checkVisibilityCSS: true }) || el.getBoundingClientRect().width < 3) continue;
      const k = `${el.tagName}.${el.className} ${el.parentElement?.className}`;
      if (!kinds.has(k)) kinds.set(k, el);
    }
    return [...kinds.values()].slice(0, 25).map((el, i) => (el.dataset.probe = String(i))).length;
  });
  const out = [];
  for (let i = 0; i < n; i++) {
    try { await page.hover(`[data-probe="${i}"]`, { timeout: 500 }); } catch { continue; }
    out.push(...(await page.evaluate(audit, { only: `[data-probe="${i}"], [data-probe="${i}"] *`, panels: false })).map((m) => 'hover ' + m));
  }
  await page.mouse.move(0, 0);
  return out;
}
const all = new Set();
async function measure(page, label, { focus = true, hover = true } = {}) {
  const found = [...await page.evaluate(audit, {}), ...(hover ? await hoverMisses(page) : []), ...(focus ? await focusMisses(page) : [])];
  const scheme = await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  check(`${label}: dark`, scheme === 'dark', scheme);
  check(`${label}: readable, nothing light left`, found.length === 0, `\n    ${[...new Set(found)].slice(0, 12).join('\n    ')}${found.length > 12 ? `\n    (${found.length} in all)` : ''}`);
  for (const m of found) all.add(`${label}: ${m}`);
}

/** Every screen: the menu, the settings, their pages, the editors and Review, with empty and error states. */
const screens = () => [
  '/admin/home', '/admin/content', '/admin/content?q=zzzz-nothing', '/admin/review', `/admin/review?draft=${D.modules}`, '/admin/my-work', '/admin/calendar', `/admin/calendar?day=${chicago(6)}`,
  '/admin', '/admin?q=zzzz-nothing', '/admin/announcements', '/admin/events', '/admin/published', '/admin/published?q=zzzz-nothing',
  '/admin/authors', `/admin/authors/${D.author}`, '/admin/churches', `/admin/churches/${D.church}`, '/admin/topics', `/admin/topics/${D.topic}`, '/admin/media', `/admin/media/${D.sha}`, `/admin/media/pick?draft=${D.story}`,
  '/admin/issues', '/admin/issues?issue=5', '/admin/pages', `/admin/pages/${D.page}`, '/admin/navigation', '/admin/sections', '/admin/sections/new', '/admin/sections/retire', '/admin/homepage', '/admin/backups',
  '/admin/organization', '/admin/header-footer', '/admin/appearance', '/admin/security', '/admin/services', '/admin/services/email', '/admin/notices', '/admin/editors', '/admin/roles', '/admin/audit',
  '/admin/account', '/admin/profile', '/admin/settings', '/admin/find?q=password', '/admin/find?q=zzzz-nothing', '/admin/help',
  `/admin/drafts/${D.story}`, `/admin/drafts/${D.modules}`, `/admin/drafts/${D.story}/notes`, '/admin/drafts/999999', `/admin/drafts/${D.story}?e=conflict`, `/admin/drafts/${D.story}?n=saved`,
];

async function walk() {
  for (const width of [1280, 390]) {
    const page = await open('dark', { width });
    for (const url of screens()) {
      await page.go(url);
      // Everything that is folded away is opened and measured too.
      await page.evaluate(() => { for (const d of document.querySelectorAll('details')) if (!d.matches('.nd-new, .adm-menu') && !d.closest('.nd-bar, dialog')) d.open = true; });
      await measure(page, `${width} ${url}`, { focus: width === 1280, hover: width === 1280 });
    }
    section(`screens at ${width}px`);
    // Dialogs and menus of the frame.
    await page.go('/admin/home');
    if (width === 1280) { await page.click('.nd-new > summary'); await measure(page, `${width} New menu`); await page.click('.nd-new > summary'); }
    else { await page.click('.nd-bar details:has(.nd-sheet-more) > summary'); await measure(page, `${width} More`, { focus: false }); }
    await page.go('/admin/home');
    await page.click('.adm-top [data-find]');
    if (await page.locator('dialog[open]').count()) {
      await page.fill('dialog[open] input[type=search]', 'Synthetic'); await page.waitForTimeout(700);
      await measure(page, `${width} search open`);
      await page.fill('dialog[open] input[type=search]', 'zzzz'); await page.waitForTimeout(700);
      await measure(page, `${width} search with nothing found`, { focus: false, hover: false });
      await page.keyboard.press('Escape');
    } else check(`${width}: search opens`, false);
    await page.go('/admin/home');
    await page.click('.adm-top [data-help]');
    await page.waitForTimeout(600);
    // Under 640px Help is a page of its own.
    check(`${width}: help opens`, width === 1280 ? await page.locator('dialog[open]').count() === 1 : new URL(page.url()).pathname === '/admin/help', page.url());
    await page.evaluate(() => { for (const d of document.querySelectorAll('dialog[open] details')) d.open = true; });
    await measure(page, `${width} help open`, { focus: width === 1280, hover: false });
    const tour = page.locator('[data-tour]:visible').first();
    if (await tour.count()) { await tour.click(); await page.waitForTimeout(500); await measure(page, `${width} tour`, { focus: false, hover: false }); }

    // The editor's tabs, its preview, and the new editor.
    await page.go(`/admin/drafts/${D.modules}`);
    for (const tab of await page.locator('.ed-sidebar [role=tab]').all()) {
      if (!await tab.isVisible()) continue;
      await tab.click(); await page.evaluate(() => { for (const d of document.querySelectorAll('.editor-studio details[data-group]')) d.open = true; });
      await measure(page, `${width} classic editor, ${(await tab.textContent()).trim()} tab`, { focus: width === 1280, hover: width === 1280 });
    }
    const preview = page.locator('[data-open-preview], button:has-text("Preview")').first();
    if (await preview.isVisible()) { await preview.click(); await page.waitForTimeout(500); await measure(page, `${width} preview dialog`, { focus: false, hover: false }); await page.keyboard.press('Escape'); }
    await page.go(`/admin/drafts/${D.story}`);
    const tryNew = page.locator('button:has-text("Try the new editor")').first();
    if (await tryNew.isVisible()) {
      await tryNew.click(); await page.waitForSelector('.cv-frame', { state: 'visible' }); await page.waitForTimeout(800);
      const frame = await page.evaluate(() => { const f = document.querySelector('.cv-frame'); return [getComputedStyle(f).colorScheme, getComputedStyle(f.contentDocument.documentElement).colorScheme, getComputedStyle(f.contentDocument.body).backgroundColor]; });
      check(`${width}: the story in the new editor keeps the public light look`, !frame[1].includes('dark') && frame[0] === 'light', frame.join(' | '));
      for (const tab of ['Photos', 'Details', 'Publish']) {
        const t = page.locator(`.ed-sidebar [role=tab]:has-text("${tab}")`).first();
        if (width < 1024) { const b = page.locator(`button:visible:has-text("${tab}")`).first(); if (await b.count()) await b.click().catch(() => {}); }
        if (await t.isVisible()) await t.click();
        await measure(page, `${width} new editor, ${tab}`, { focus: width === 1280, hover: width === 1280 });
      }
    } else check(`${width}: the new editor is offered`, false);
    await page.context().close();
    section(`dialogs and editors at ${width}px`);
  }
  // Error states that only a post shows, the bulk bar with a row ticked, and another role's screens.
  const page = await open('dark');
  await page.go('/admin');
  await page.locator('input[name=id]').first().check();
  await measure(page, 'drafts with a row ticked', { focus: false, hover: false });
  await page.click('.bulk-bar button:has-text("Edit")').catch(() => {});
  await measure(page, 'bulk page');
  await page.go('/admin/account');
  if (await page.locator('#current').count()) {
    await page.fill('#current', 'not the password at all'); await page.fill('#next', 'a made-up passphrase here'); await page.fill('#confirm', 'a made-up passphrase here'); await page.fill('#pw-code', '000000');
    await page.click('button:has-text("Change password")');
    check('a refused form says why', await page.locator('.admin-error').first().isVisible());
    await measure(page, 'account with an error', { focus: false, hover: false });
  }
  await page.context().close();
  const writer = await open('writer', { os: 'dark' });
  for (const url of ['/admin/home', '/admin/content', '/admin/my-work', '/admin/find?q=editors']) { await writer.go(url); await measure(writer, `writer ${url}`, { focus: false, hover: false }); }
  await writer.context().close();
  section('error states and a writer');
}

// ---------- the choice ----------
async function choice() {
  const darkStyle = (html) => /<style data-dark="(\w+)">\s*@media screen( and \(prefers-color-scheme: dark\))?/.exec(html);
  for (const who of ['device', 'light', 'dark', 'current']) {
    const html = (await get(who, '/admin/my-work')).text, m = darkStyle(html);
    if (who === 'device') check('Device: the server sends the dark set behind prefers-color-scheme', m?.[1] === 'device' && !!m[2]);
    else if (who === 'dark') check('Dark: the server sends it for any device', m?.[1] === 'dark' && !m[2]);
    else check(`${who}: no dark set is sent`, !m && !html.includes('data-dark='));
  }
  check('sign-in pages are sent no dark set', !(await get(null, '/admin/login')).text.includes('data-dark='));
  const bg = (page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  for (const [who, os, want] of [['device', 'dark', true], ['device', 'light', false], ['light', 'dark', false], ['dark', 'light', true], ['current', 'dark', false]]) {
    const page = await open(who, { os }); await page.go('/admin/my-work');
    check(`${who} on a ${os} device is ${want ? 'dark' : 'light'}`, ((await bg(page)) === 'rgb(8, 28, 41)') === want, await bg(page));
    if (want) { await page.emulateMedia({ media: 'print' }); check(`${who}: print is not dark`, (await bg(page)) !== 'rgb(8, 28, 41)'); }
    await page.context().close();
  }
  const forced = await open('dark'); await forced.emulateMedia({ forcedColors: 'active' }); await forced.go('/admin/content');
  check('forced colors still take over', await forced.evaluate(() => matchMedia('(forced-colors: active)').matches && getComputedStyle(document.body).backgroundColor !== 'rgb(8, 28, 41)'));
  await forced.context().close();
  const scheme = (who) => one('SELECT color_scheme s FROM users WHERE id = ?', P[who].id).s;
  const post = (who, fields, o) => req(who, 'POST', '/api/admin/dashboard', fields, o);
  const others = () => JSON.stringify(q('SELECT id, color_scheme, new_dashboard, updated_at, role, access FROM users WHERE id <> ?', P.writer.id));
  const before = others(), audits = one('SELECT COUNT(*) n FROM audit_log').n;
  check('everyone starts on Device', scheme('writer') === 'device' && scheme('device') === 'device');
  let r = await post('writer', { scheme: 'dark', page_user: String(P.writer.id), id: String(P.light.id), back: '/admin/my-work' });
  check('the choice is a form post that comes back to the page', r.status === 303 && r.loc === '/admin/my-work' && scheme('writer') === 'dark', `${r.status} ${r.loc}`);
  check('...only one’s own, with no audit entry', others() === before && one('SELECT COUNT(*) n FROM audit_log').n === audits);
  for (const [back, want] of [['/admin/media?source=hidden', '/admin/media'], ['/admin/roles?role=contributor', '/admin/roles'], ['/admin/content?type=event', '/admin/content?type=event']]) {
    r = await post('writer', { scheme: 'dark', back });
    check(`a page with a query comes back to that page (${back})`, r.loc === want, r.loc);
  }
  for (const back of ['https://evil.invalid/', '//evil.invalid', '/admin/..%2f', '/submit/', '']) {
    r = await post('writer', { scheme: 'dark', back });
    check(`a way back that is not ours is not followed (${back || 'none'})`, r.loc === '/admin/account?look=saved#appearance', r.loc);
  }
  r = await post('writer', { scheme: 'light', page_user: String(P.dark.id) });
  check('a form from another person’s page changes nothing', r.status === 409 && scheme('writer') === 'dark' && scheme('dark') === 'dark', `${r.status}`);
  check('a cross-origin post is refused', (await post('writer', { scheme: 'light' }, { origin: 'https://evil.invalid' })).status === 403 && scheme('writer') === 'dark');
  check('an unknown choice is refused', (await post('writer', { scheme: 'sepia' })).status === 400 && scheme('writer') === 'dark');
  check('signed out, it is refused', (await post(null, { scheme: 'light' })).status >= 300);

  const staged = await open('dark', { os: 'light' });
  await staged.go('/admin/organization');
  await staged.fill('.org-form input[name=name]', 'Typed and not saved');
  const press = (v) => staged.click(`.adm-side .nd-scheme button[value=${v}]`);
  const till = (v) => staged.waitForFunction((x) => document.querySelector(`.adm-side .nd-scheme button[value=${x}]`).getAttribute('aria-pressed') === 'true', v);
  await press('light'); await till('light');
  check('the buttons change the colors in place', scheme('dark') === 'light' && (await bg(staged)) !== 'rgb(8, 28, 41)');
  await press('dark'); await till('dark');
  check('...back to dark, with what was typed still there', scheme('dark') === 'dark' && (await bg(staged)) === 'rgb(8, 28, 41)' && await staged.inputValue('.org-form input[name=name]') === 'Typed and not saved');
  await press('device'); await till('device');
  const light = await bg(staged); await staged.emulateMedia({ colorScheme: 'dark' });
  check('...and Device follows the device', light !== 'rgb(8, 28, 41)' && (await bg(staged)) === 'rgb(8, 28, 41)');
  await staged.route('**/api/admin/dashboard', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: 'Sign in' }));
  await press('light'); await staged.waitForFunction(() => document.querySelector('.adm-side .nd-scheme-said').textContent);
  check('a choice that was not saved is said, and nothing changes', scheme('dark') === 'device' && (await bg(staged)) === 'rgb(8, 28, 41)' && await staged.inputValue('.org-form input[name=name]') === 'Typed and not saved');
  await staged.context().close();
  run("UPDATE users SET color_scheme = 'dark' WHERE id = ?", P.dark.id);

  const page = await open('writer', { js: false, os: 'light' });
  await page.go('/admin/account');
  check('My account shows the choice', await page.locator('#appearance input[value=dark]').isChecked());
  await page.check('#appearance input[value=light]');
  await page.click('#appearance button');
  check('saved without JavaScript, and it says so', scheme('writer') === 'light' && (await page.locator('.admin-ok').textContent()).includes('saved') && await page.locator('#appearance input[value=light]').isChecked());
  await page.go('/admin/calendar');
  await page.click('.adm-side .nd-scheme button[value=dark]');
  check('the frame’s buttons work without JavaScript and keep the page', scheme('writer') === 'dark' && page.url().endsWith('/admin/calendar') && await page.locator('.adm-side .nd-scheme button[value=dark]').getAttribute('aria-pressed') === 'true', page.url());
  for (const b of await page.locator('.adm-side .nd-scheme button').all()) { const box = await b.boundingBox(); check('each button is large enough (32px with a mouse on a wide window, else 44px)', box.height >= ((await page.evaluate(() => matchMedia('(min-width: 1024px) and (pointer: fine)').matches)) ? 31.5 : 43.5) && box.width >= 44, JSON.stringify(box)); }
  await page.setViewportSize({ width: 360, height: 800 }); await page.go('/admin/account');
  check('My account fits 360px', await page.evaluate(() => document.documentElement.scrollWidth <= 360));
  await page.context().close();
  check('the settings search finds it', (await get('writer', '/admin/find?q=dark+mode')).text.includes('/admin/account#appearance'));
  check('the current dashboard’s My account has no such choice', !(await get('current', '/admin/account')).text.includes('id="appearance"'));
  section('the choice');
}

// ---------- no color without a dark value ----------
function literals() {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const walkDir = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkDir(`${d}/${e.name}`) : [`${d}/${e.name}`]));
  const dark = read('src/styles/admin-dark.css'), shell = read('src/layouts/Admin.astro');
  const darkHas = new Set([...dark.matchAll(/(--adm-[\w-]+)\s*:/g)].map((m) => m[1]));
  const light = /body\.admin \{([\s\S]*?)--adm-sans/.exec(shell)[1];
  for (const [, t] of light.matchAll(/(--adm-[\w-]+)\s*:/g)) if (!/radius/.test(t)) check(`${t} has a dark value`, darkHas.has(t));
  // What shows the public site, or has to be what it is, and so is the same in both.
  const KEEP = /\.totp-qr|\.design-wire|\.w-img|\.theme-sample|\.ts-|\.accent-samples|\.sb-focal-marker|\.ed-photo-label|\.ntc iframe|\.ed-preview iframe|\.ed-dialog iframe|\.cv-page|\.preview-|\.ds-nophoto|\.cl-code/;
  const files = [...walkDir('src/styles').filter((f) => /\/(admin[\w-]*|story-builder)\.css$/.test(f) && !/admin-dark|canvas-frame/.test(f)),
    ...walkDir('src/layouts').filter((f) => f.endsWith('Admin.astro')), ...walkDir('src/pages/admin').filter((f) => f.endsWith('.astro') && !f.includes('preview.astro') && !f.endsWith('audience/links/[id]/print.astro')), // a sheet of paper (issue #280)
    ...walkDir('src/components').filter((f) => f.endsWith('.astro') && /Admin|Draft|New|Bulk|Library|Profile|Account|PageModule|ViewAs|Calendar|SectionNote/.test(f))];
  const bad = [], unknown = [];
  for (const f of files) {
    let css = read(f);
    if (f.endsWith('.astro')) css = [...css.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
    for (let line of css.replace(/\/\*[\s\S]*?\*\//g, '').split('\n')) {
      if (KEEP.test(line) || /^\s*--adm-[\w-]+:/.test(line)) continue;
      // A fallback is fine when the dark set gives its token a value; take those out, innermost first.
      for (let was; was !== line;) { was = line; line = line.replace(/var\((--[\w-]+),\s*((?:[^()]|\([^()]*\))*)\)/, (m, t, fallback) => {
        if (darkHas.has(t) || /^--(e|line|sans|serif|gutter|radius|ed)/.test(t) || !/#[0-9a-fA-F]{3}|rgba?\(|\b(white|black)\b/.test(fallback)) return 'V';
        if (/^var\(|^V$/.test(fallback) || (t === '--accent') || (t === '--navy' && /var\(--adm-step/.test(was))) return 'V';
        unknown.push(`${f}: ${t}`); return 'V';
      }); }
      for (const m of line.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|(?<=[:\s,])(white|black)\b(?!-)/g)) {
        const c = m[0];
        // Translucent colors are shadows, backdrops and washes over the dark side bar: they suit both.
        if (/^rgba?\(.*[\/,]\s*0?\.\d+\s*\)$/.test(c) || (/^#([0-9a-f]{8}|[0-9a-f]{4})$/i.test(c))) continue;
        bad.push(`${f}: ${c} in ${line.trim().slice(0, 90)}`);
      }
    }
  }
  check('every admin color is a token or falls back under one the dark set holds', bad.length === 0, `\n    ${bad.slice(0, 20).join('\n    ')}`);
  check('every fallback token has a dark value', unknown.length === 0, [...new Set(unknown)].join(', '));
  const scripts = walkDir('src/scripts').filter((f) => /draft-editor|page-editor|editor-|profile-|publish-note|new-find|review|role-preview/.test(f));
  const inline = scripts.flatMap((f) => [...read(f).matchAll(/\.style\.(color|background\w*|borderColor)\s*=\s*([^;\n]+)/g)].filter((m) => /#|rgb/.test(m[2]) && !m[2].includes('var(--adm-')).map((m) => `${f}: ${m[0]}`));
  check('no script paints a fixed color on the dashboard', inline.length === 0, inline.join(' | '));
  section('colors in the styles');
}

// ---------- light is what it was ----------
function release(ref) {
  if (process.env.BASE_ROOT) return process.env.BASE_ROOT;
  const dir = path.join(scratch, 'release'); fs.mkdirSync(dir);
  try { execFileSync('sh', ['-c', 'git archive "$1" -o "$2/r.tar" && tar -x -f "$2/r.tar" -C "$2"', 'sh', ref, dir], { cwd: ROOT, stdio: 'ignore' }); } catch { return null; }
  let m = ROOT; while (!fs.existsSync(path.join(m, 'node_modules/astro')) && path.dirname(m) !== m) m = path.dirname(m);
  fs.symlinkSync(path.join(m, 'node_modules'), path.join(dir, 'node_modules'));
  execFileSync(process.execPath, [path.join(m, 'node_modules/astro/bin/astro.mjs'), 'build'], { cwd: dir, stdio: 'ignore' });
  return dir;
}
const looks = () => {
  // .nd-scheme and #appearance are dark mode's own; the Style guide menu entry and its permission's row in Roles are issue #260's.
  for (const el of document.querySelectorAll('.rl-row')) if (/style guide/i.test(el.textContent)) el.remove();
  // ...and issue #296's one new menu link and Settings group, Features; issue #262 adds Search.
  for (const el of document.querySelectorAll('.nd-scheme, #appearance, li:has(> a[href="/admin/features"]), li:has(> a[href="/admin/search"]), section[aria-labelledby="set-search"], li:has(> a[href="/admin/style-guide"]), section[aria-labelledby="set-features"]')) el.remove();
  for (const el of document.querySelectorAll('.rl-row')) if (['Features', 'Reader search'].includes(el.querySelector('.rl-name')?.firstChild?.textContent.trim())) el.remove(); // the new permissions' rows
  // Issue #267's built-in Communicator role: an older release on the same database lists it; here it is hidden while off.
  for (const el of document.querySelectorAll('li:has(> a[href="/admin/roles?role=communicator"]), label:has(> input[value="communicator"]), input[value="communicator"]')) el.remove();
  document.activeElement?.blur();
  return [...document.querySelectorAll('body, body *')].filter((el) => !el.closest('script, style, iframe')).map((el) => {
    const s = getComputedStyle(el);
    return [`${el.tagName}.${el.getAttribute('class') ?? ''}`, s.color, s.backgroundColor, s.borderTopColor, s.borderLeftColor, s.borderBottomColor, s.outlineColor, s.boxShadow, s.fill, s.stroke, s.colorScheme, s.opacity].join(' | ');
  });
};
async function unchanged() {
  const old = release(process.env.BASE_REF || 'origin/main');
  if (!old) { check('the earlier release to compare with is there', false, 'set BASE_REF or BASE_ROOT'); return; }
  run('PRAGMA wal_checkpoint(TRUNCATE)');
  const copy = path.join(scratch, 'data-old'); fs.cpSync(dataDir, copy, { recursive: true });
  // Rolling back: the earlier release opens the database this one migrated and wrote to.
  if (!(await start(old, PORT + 1, copy))) { check('the earlier release starts on the newer database', false, logs.slice(-5).join('')); return; }
  for (const url of ['/admin/account', '/admin/home', '/admin/my-work', '/admin/login']) { const r = await get('dark', url, { base: OLD }); check(`rolled back: ${url} opens`, r.status === 200 || r.status === 302, `${r.status}`); }
  let compared = 0;
  for (const [who, os] of [['light', 'dark'], ['device', 'light'], ['current', 'dark']]) {
    const a = await open(who, { os }), b = await open(who, { os, base: OLD });
    for (const url of screens().filter((u) => !/find|audit|editors|account|help|pick/.test(u))) {
      const [x, y] = [await a.go(url), await b.go(url)];
      if (x.status() !== y.status() || (who !== 'current' && y.url().replace(OLD, '') !== a.url().replace(BASE, ''))) continue;
      // The release before counts permissions seeded since as ones it doesn't know, and says so (issue #269 added two).
      await b.evaluate(() => document.querySelectorAll('[data-unknown]').forEach((e) => e.remove()));
      const [m, n] = [await a.evaluate(looks), await b.evaluate(looks)];
      // Everything that was there still looks the same, as many times. A later release may add to a screen, so what is
      // new is not compared; a changed color leaves one of the earlier ones missing.
      const left = new Map(); for (const v of m) left.set(v, (left.get(v) ?? 0) + 1);
      const lost = n.filter((v) => { const k = left.get(v) ?? 0; left.set(v, k - 1); return k < 1; });
      compared++;
      check(`${who} (${os} device) ${url} looks as it did`, !lost.length, `${lost.length} missing, first: ${lost[0]}`);
    }
    await a.context().close(); await b.context().close();
  }
  check('enough pages were compared', compared > 90, String(compared));
  section('light pages against the release before');
}

async function pictures() {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  for (const width of [1280, 390]) {
    const page = await open('dark', { width });
    const snap = async (label) => page.screenshot({ path: `${shots}/${label}-${width}.png` });
    for (const [label, url] of [['home', '/admin/home'], ['content', '/admin/content'], ['review', `/admin/review?draft=${D.modules}`], ['settings', '/admin/settings'], ['roles', '/admin/roles'], ['calendar', '/admin/calendar'], ['editor-classic', `/admin/drafts/${D.modules}`]]) { await page.go(url); await snap(label); }
    await page.go(`/admin/drafts/${D.story}`);
    await page.locator('button:has-text("Try the new editor")').first().click(); await page.waitForTimeout(1200); await snap('editor-new');
    await page.go('/admin/home'); await page.click('.adm-top [data-find]'); await page.fill('dialog[open] input[type=search]', 'Synthetic'); await page.waitForTimeout(700); await snap('search');
    await page.context().close();
  }
}

run: try {
  seed();
  if (!(await start(ROOT, PORT, dataDir))) throw new Error('the server did not start: ' + logs.join(''));
  const form = new FormData();
  form.set('op', 'upload'); form.set('version', String(one('SELECT updated_at u FROM drafts WHERE id = ?', D.story).u));
  form.append('photos', new Blob([png(1600, 1000)], { type: 'image/png' }), 'made-up.png');
  await req('dark', 'POST', `/api/admin/drafts/${D.story}/photos`, form);
  const libraryForm = new FormData();
  libraryForm.set('page_user', String(P.dark.id)); libraryForm.append('photos', new Blob([png(900, 600)], { type: 'image/png' }), 'library.png');
  await req('dark', 'POST', '/admin/media', libraryForm);
  D.sha = one('SELECT sha256 s FROM library_photos LIMIT 1')?.s ?? '0'.repeat(64);
  await req('dark', 'POST', '/admin/pages', { page_user: String(P.dark.id), title: 'Synthetic about page' });
  D.page = one('SELECT id FROM pages LIMIT 1')?.id ?? 1;
  check('the made-up photo and page are there', !!one('SELECT 1 FROM draft_photos') && !!one('SELECT 1 FROM pages'));
  literals();
  const playwright = findPlaywright('the browser checks and everything after them');
  if (!playwright) break run;
  browser = await playwright.chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  await choice();
  run("UPDATE users SET color_scheme = 'device' WHERE id = ?", P.writer.id);
  if (!process.env.SKIP_WALK) await walk();
  await pictures();
  if (!process.env.SKIP_BASE) await unchanged();
} catch (e) {
  check('the run finishes', false, e.stack);
} finally {
  await browser?.close();
  for (const s of servers) s.kill();
  if (process.env.LIST) fs.writeFileSync(process.env.LIST, [...all].join('\n'));
  fs.rmSync(scratch, { recursive: true, force: true });
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
}
