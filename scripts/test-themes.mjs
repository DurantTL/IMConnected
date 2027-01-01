// Issue #196: color themes and section accents. Every pair is computed, from the tokens in global.css and again from what
// the browser actually paints (hover, focus, pressed, selected and the resting borders of controls included); saving,
// preview, caching, prerendered pages, print, forced colors and the color-literal inventory are tested against real
// servers on throwaway DATA_DIRs with synthetic data only.
// The identity and rollback checks compare the Current theme with a build from BEFORE themes (HTML, computed styles,
// pixels). That proves something only for the change that introduced themes. After it is merged, origin/main has themes
// itself, so those checks SKIP with a line saying so (never fail); the pinned Current tokens keep guarding the colors.
// To run them again, point BASE_REF at the last commit before themes (and expect differences from later changes).
// Run `npm run build` first. Needs Playwright (PLAYWRIGHT_ROOT, CHROMIUM_PATH) and git.
//   BASE_REF   the commit to compare the Current theme with (default origin/main); BASE_ROOT an already built checkout of it.
//   AXE_JS     optional path to axe.min.js.   SHOTS=<dir> also writes the review screenshots.   PORT (default 5800, uses +1).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { THEME_KEYS, THEME_INFO, DEFAULT_THEME, normalizeTheme, readableTheme, appearanceAttrs, stampHtml } from '../src/lib/themes.ts';
import { SECTION_KEYS, DEFAULT_SECTIONS as SECTIONS } from '../src/lib/site.ts';
import { withoutEntranceScript } from './without-entrance-script.mjs';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd(), PORT = Number(process.env.PORT || 5800), BASE = `http://localhost:${PORT}`, OLD = `http://localhost:${PORT + 1}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-themes-'));
const DATA = path.join(scratch, 'data'), OLD_DATA = path.join(scratch, 'old-data');
let checks = 0, db, browser; const failed = [], servers = [], logs = [], notes = [];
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
// Machado et al. (2009), severity 1, in linear RGB.
const CVD = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
const simulate = (c, m) => { const v = rgb(c).map(lin); return CVD[m].map((row) => Math.max(0, Math.min(1, row.reduce((s, k, j) => s + k * v[j], 0)))); };
const toSrgb = (v) => v.map((c) => Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)));
const lab = ([r, g, b]) => {
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
};
const deltaE = (a, b, m) => Math.hypot(...lab(simulate(a, m)).map((v, i) => v - lab(simulate(b, m))[i]));

/* ---------- the tokens, read from global.css ---------- */
const css = read('src/styles/global.css');
const declarations = (block) => Object.fromEntries([...block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const rootTokens = declarations(/^:root \{([\s\S]*?)^\}/m.exec(css)[1]);
const themeBlocks = Object.fromEntries([...css.matchAll(/^\[data-theme='(\w+)'\] \{([^}]*)\}/gm)].map((m) => [m[1], declarations(m[2])]));
const accentBlock = declarations(/^\[data-section-accents\] \{([^}]*)\}/m.exec(css)[1]);
const ACCENT_TOKENS = ['--brand', '--brand-text', '--brand-press', '--brand-soft', '--accent', '--accent-soft', '--accent-pale', '--focus', '--line', '--field-line'];
const tokens = (theme) => ({ ...rootTokens, ...(theme === 'current' ? {} : themeBlocks[theme]) });

/* ---------- the pairs the styles use, computed from the tokens ---------- */
const NAVY = '#0B3954', NAVY_DEEP = '#072c42', CHARCOAL = '#36383A', VIDEO = '#102d35';
function pairs(theme) {
  const t = tokens(theme), bg = t['--bg'], white = t['--surface'], grey = t['--surface-2'], ink = t['--ink'], ink2 = t['--ink-2'], ink3 = t['--ink-3'];
  const light = { 'paper': bg, 'white': white, 'grey': grey, 'soft': t['--brand-soft'] };
  const out = [], add = (name, fg, back, min) => out.push({ name, value: ratio(fg, back), min });
  for (const [on, back] of Object.entries(light)) {
    add(`link and label text on ${on}`, t['--brand-text'], back, 4.5);
    add(`headline ink on ${on}`, ink, back, 4.5);
    add(`secondary ink on ${on}`, ink2, back, 4.5);
    add(`date and caption ink on ${on}`, ink3, back, 4.5);
    add(`focus outline on ${on}`, t['--focus'], back, 3);
    add(`selected chip, page number or rule in --brand on ${on}`, t['--brand'], back, 3);
    add(`selected chip and hover card bar in --brand-text on ${on}`, t['--brand-text'], back, 3);
  }
  for (const [on, back] of Object.entries(light)) add(`resting control border on ${on}`, t['--field-line'], back, 3);
  add('large italic word in --brand on paper (search)', t['--brand'], bg, 3);
  add('white button label on --brand', '#ffffff', t['--brand'], 4.5);
  add('white label on a hovered button', t['--brand-ink'], t['--brand-text'], 4.5);
  add('white label on a pressed button', t['--brand-ink'], t['--brand-press'], 4.5);
  add('navy label on the bright button', t['--accent-ink'], t['--accent'], 4.5);
  add('navy label on the hovered bright button', t['--accent-ink'], mix(t['--accent'], 60, '#ffffff'), 4.5);
  add('navy label on the pressed bright button', t['--accent-ink'], mix(t['--accent'], 84, t['--brand-text']), 4.5);
  add('navy text on soft background', t['--brand-text'], t['--accent-soft'], 4.5);
  add('navy text on a soft hover fill', ink, t['--accent-soft'], 4.5);
  add('navy text on a soft press fill', ink, t['--line'], 4.5);
  add('secondary text on a soft press fill (share, listen, search)', ink2, t['--line'], 4.5);
  for (const [on, back] of [['navy', NAVY], ['deep navy', NAVY_DEEP]]) {
    add(`bright accent text on ${on}`, t['--accent'], back, 4.5);
    add(`pale accent text on ${on}`, t['--accent-soft'], back, 4.5);
    add(`bright focus outline and selected underline on ${on}`, t['--accent'], back, 3);
  }
  add('bright focus outline on the charcoal masthead', t['--accent'], CHARCOAL, 3);
  add('link on the dark video panel', t['--accent-pale'], VIDEO, 4.5);
  add('video dialog close button label on its soft hover fill', VIDEO, t['--accent-soft'], 4.5);
  add('video dialog close button label on its soft press fill', VIDEO, t['--line'], 4.5);
  add('checkbox and radio color on paper', t['--brand-text'], bg, 3);
  if (theme !== 'current') { // the board aliases exist only under a theme
    add('board invitation: white on the deep panel', '#ffffff', t['--brand-press'], 4.5);
    add('board invitation: body text on the deep panel', '#dae7e7', t['--brand-press'], 4.5);
    add('board invitation: icon and focus on the deep panel', t['--accent'], t['--brand-press'], 3);
    add('board links on the flyer tint', t['--brand-text'], t['--brand-soft'], 4.5);
  }
  return out;
}
function sectionPairs(theme) {
  const t = tokens(theme), out = [];
  for (const key of SECTION_KEYS) {
    const c = accentBlock[`--sec-${key}`];
    for (const [on, back] of [['paper', t['--bg']], ['white', t['--surface']], ['grey', t['--surface-2']], ['soft', t['--brand-soft']], ['hover fill', t['--accent-soft']], ['press fill', t['--line']]]) out.push({ name: `${key} label on ${on}`, value: ratio(c, back), min: 4.5 });
    out.push({ name: `white on the ${key} selected chip`, value: ratio('#ffffff', c), min: 4.5 });
  }
  return out;
}

/* ---------- color literals: a fixed inventory of the public styles ---------- */
// Every stylesheet in src/styles except the dashboard's, by rule: admin-*.css and the story editor's story-builder.css
// (a check below fails if a public file ever imports one of those).
const ADMIN_STYLE = /^(admin-.*|story-builder)\.css$/;
// Dashboard components: by name (the new frame's are listed one by one), and only while no public file imports them
// (checked below).
const ADMIN_COMPONENT = /^((Admin|Draft|Bulk|Calendar|LibraryGrid|FreshField|SectionChecks|SectionNote)|(New(Bar|Icon|Menu|Shell|User)\.astro$))/;
const PUBLIC_STYLES = [...fs.readdirSync(path.join(ROOT, 'src/styles')).filter((f) => f.endsWith('.css') && !ADMIN_STYLE.test(f)).map((f) => `src/styles/${f}`),
  'src/layouts/Base.astro', 'src/lib/story-media-render.ts', 'src/lib/story-block-render.ts', 'src/lib/announcement-render.ts',
  ...fs.readdirSync(path.join(ROOT, 'src/components')).filter((f) => f.endsWith('.astro') && !ADMIN_COMPONENT.test(f)).map((f) => `src/components/${f}`),
  ...fs.readdirSync(path.join(ROOT, 'src/pages'), { recursive: true }).map(String).filter((f) => f.endsWith('.astro') && !f.startsWith('admin')).map((f) => `src/pages/${f}`),
  ...fs.readdirSync(path.join(ROOT, 'src/scripts')).filter((f) => /^(event-spotlight|listen|photo-carousel|photo-viewer|site-chrome-refresh|site-motion|story-video|view-transition)\./.test(f)).map((f) => `src/scripts/${f}`)];
const NAMED = 'white|black|teal|aqua|cyan|navy|mint|red|green|blue|gold|orange|purple|gray|grey|silver|maroon|olive|lime|yellow|fuchsia';
/** Custom properties global.css itself defines. A var() fallback behind one of these is not a new color. */
const KNOWN_TOKENS = new Set([...read('src/styles/global.css').matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
/** The distinct colors written out in a file, outside the token blocks; comments and fallbacks of known tokens do not count. */
function colorLiterals(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
    .replace(/^:root \{[\s\S]*?^\}/m, '').replace(/^\[data-(theme='\w+'|section-accents)\] \{[^}]*\}/gm, '').replace(/^\s*:root\[data-theme\], :root\[data-section-accents\] \{ --[^}]*\}/gm, '')
    .replace(/var\(\s*(--[\w-]+)\s*,\s*(?:[^()]|\([^()]*\))*\)/g, (all, name) => (KNOWN_TOKENS.has(name) ? '' : all));
  const out = new Set();
  const hit = (v) => out.add(v.toLowerCase().replace(/\s+/g, ''));
  for (const m of text.matchAll(/(?<![\w&/="'-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])|\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch)\([^)]*\)/g)) { if (!/^#\d{3}$/.test(m[0]) || /[:,(]\s*$/.test(text.slice(Math.max(0, m.index - 6), m.index))) hit(m[0]); }
  for (const m of text.matchAll(new RegExp(`(?:color|background|border[\\w-]*|outline[\\w-]*|fill|stroke|box-shadow|fillStyle)\\s*[:=][^;{}\\n]*?(?<![\\w-])(${NAMED})(?![\\w-])`, 'g'))) hit(m[1]);
  return [...out].sort();
}
/** `file: color` for every color in `found` that the inventory does not list for that file. Removing a color never fails. */
const unlisted = (inventory, found) => Object.entries(found).flatMap(([f, colors]) => colors.filter((c) => !(inventory[f] ?? []).includes(c)).map((c) => `${f}: ${c}`));
const whatToDo = (list) => `New color written out in a public style:\n       ${list.join('\n       ')}\n     Do this: replace it with a token, for example var(--brand-text), var(--accent) or var(--field-line) (the list is at the top of src/styles/global.css).\n     Only if this color must look the same in every theme: run  WRITE_INVENTORY=1 node scripts/test-themes.mjs  and commit scripts/theme-color-inventory.json, saying why.`;
const INVENTORY = path.join(ROOT, 'scripts/theme-color-inventory.json');

/* ---------- servers ---------- */
function start(root, port, dataDir, label, probe = '/admin/login') {
  const server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: root, env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir, SITE_URL: `http://localhost:${port}`, AUTH_SECRET: 'synthetic-themes-auth-' + 's'.repeat(40), AGENT_API_TOKEN: '', PUBLISH_TOKEN: '', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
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
const stop = async (s) => { if (s.exitCode !== null) return; const gone = new Promise((r) => s.once('exit', r)); s.kill(); await gone; };

/** A build of the site from before themes (BASE_ROOT, or BASE_REF exported and built), or why there is none. */
function baseBuild() {
  const has = (dir) => fs.existsSync(path.join(dir, 'src/lib/themes.ts'));
  if (process.env.BASE_ROOT) return has(process.env.BASE_ROOT) ? { skip: 'BASE_ROOT already has themes' } : { root: process.env.BASE_ROOT };
  const ref = process.env.BASE_REF || 'origin/main';
  const dir = path.join(scratch, 'base'); fs.mkdirSync(dir);
  try { execFileSync('sh', ['-c', 'git archive "$1" -o "$2/base.tar" && tar -x -f "$2/base.tar" -C "$2"', 'sh', ref, dir], { cwd: ROOT, stdio: 'ignore' }); } catch { return { skip: `${ref} is not in this checkout` }; }
  if (has(dir)) return { skip: `${ref} already has themes` };
  let modules = ROOT; while (!fs.existsSync(path.join(modules, 'node_modules/astro')) && path.dirname(modules) !== modules) modules = path.dirname(modules);
  fs.symlinkSync(path.join(modules, 'node_modules'), path.join(dir, 'node_modules'));
  execFileSync(process.execPath, [path.join(modules, 'node_modules/astro/bin/astro.mjs'), 'build'], { cwd: dir, stdio: 'ignore' });
  return { root: dir };
}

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
const setLook = (page, theme, accents) => page.evaluate(({ theme, accents }) => {
  const h = document.documentElement; h.removeAttribute('data-theme'); h.removeAttribute('data-section-accents');
  if (theme !== 'current') h.setAttribute('data-theme', theme);
  if (accents) h.setAttribute('data-section-accents', 'on');
}, { theme, accents });

/** Colors, backgrounds, borders and outlines of every element and its pseudo-elements. */
const fingerprint = () => [...document.querySelectorAll('html, body, body *')].flatMap((el) => [null, '::before', '::after'].map((p) => {
  const s = getComputedStyle(el, p);
  return p && s.content === 'none' ? '' : [s.color, s.backgroundColor, s.borderTopColor, s.borderBottomColor, s.borderLeftColor, s.outlineColor, s.outlineStyle, s.textDecorationColor, s.accentColor, s.fill, s.stroke, s.boxShadow, s.scrollbarColor].join();
}));

async function context(options = {}, role) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block', ...options });
  await ctx.route((url) => !url.hostname.startsWith('localhost'), (route) => route.abort());
  if (role) await ctx.addCookies([{ name: '__Host-imc_session', value: sessions[role].token, url: BASE.replace('http:', 'https:'), httpOnly: true, secure: true, sameSite: 'Lax' }]).catch(() => ctx.setExtraHTTPHeaders({ Cookie: `__Host-imc_session=${sessions[role].token}` }));
  if (role) await ctx.setExtraHTTPHeaders({ Cookie: `__Host-imc_session=${sessions[role].token}` });
  return ctx;
}
/** Full page as PNG bytes, with every lazy photo loaded first. */
async function shot(page) {
  await page.evaluate(async () => { for (const i of document.images) i.loading = 'eager'; await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); });
  return page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' });
}
const get = async (url, role, extra = {}, base = BASE) => { const res = await fetch(base + url, { redirect: 'manual', headers: { ...(role ? { Cookie: `__Host-imc_session=${sessions[role].token}`, Origin: base } : {}), ...extra } }); return { status: res.status, text: await res.text(), headers: res.headers }; };
const post = async (url, fields, role = 'admin', extra = {}) => { const res = await fetch(BASE + url, { method: 'POST', redirect: 'manual', headers: { ...(role ? { Cookie: `__Host-imc_session=${sessions[role].token}` } : {}), Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded', ...extra }, body: new URLSearchParams(fields) }); return { status: res.status, text: await res.text(), headers: res.headers }; };
const saved = () => db.prepare('SELECT version,theme,section_accents FROM site_appearance WHERE id=1').get() ?? { version: 0, theme: 'current', section_accents: 0 };
const save = async (theme, accents) => { const r = await post('/admin/appearance', { version: String(saved().version), theme, ...(accents ? { section_accents: 'on' } : {}) }); assert.equal(r.status, 200, `save ${theme}: ${r.status}`); return r; };
const htmlTag = (html) => /<html\b[^>]*>/i.exec(html)?.[0] ?? '';
const tagFor = (theme, accents) => `<html lang="en"${theme === 'current' ? '' : ` data-theme="${theme}"`}${accents ? ' data-section-accents="on"' : ''}>`;
const normalize = (s) => withoutEntranceScript(s).replace(/\/_astro\/[^"'?]+?\.css/g, '/_astro/style.css').replace(/\/_astro\/([^"'?]+?)\.[\w-]{8}\.js/g, '/_astro/$1.js').replaceAll(OLD, BASE).replace(/"generated": "[^"]+"/, '"generated": ""');
const AUDIT_COUNT = () => db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='appearance.update'").get().c;

run: try {
  /* ===== the rules and the tokens ===== */
  check('the themes are Current (default) and three alternatives, each with a plain name and one line', JSON.stringify(THEME_KEYS) === '["current","wheat","cedar","brick"]' && DEFAULT_THEME === 'current' && THEME_KEYS.every((k) => THEME_INFO[k].label && THEME_INFO[k].note && !THEME_INFO[k].note.includes('\n')));
  check('saving refuses anything that is not exactly a theme key', ['', 'Wheat', 'wheat ', 'purple', '__proto__', null, undefined, 1, {}].every((v) => { try { normalizeTheme(v); return false; } catch { return true; } }) && THEME_KEYS.every((k) => normalizeTheme(k) === k));
  check('reading anything unknown gives Current', ['neon', '', null, undefined, 3, {}, 'constructor'].every((v) => readableTheme(v) === 'current') && readableTheme('brick') === 'brick');
  check('Current without accents adds no attribute and stamps nothing', JSON.stringify(appearanceAttrs({ theme: 'current', sectionAccents: false })) === '{}' && stampHtml('<!DOCTYPE html><html lang="en"><head>', { theme: 'current', sectionAccents: false }) === null);
  check('stamping adds the attributes to the <html> tag only', stampHtml('<!DOCTYPE html><html lang="en"><head></head><body><html></body></html>', { theme: 'cedar', sectionAccents: true }) === '<!DOCTYPE html><html lang="en" data-theme="cedar" data-section-accents="on"><head></head><body><html></body></html>');
  check('each theme has a token block in global.css that sets exactly the accent tokens', JSON.stringify(Object.keys(themeBlocks).sort()) === JSON.stringify([...THEME_KEYS].sort()) && THEME_KEYS.every((k) => JSON.stringify(Object.keys(themeBlocks[k]).sort()) === JSON.stringify([...ACCENT_TOKENS].sort())));
  check('the :root tokens are the Current theme', ACCENT_TOKENS.every((t) => rootTokens[t].toLowerCase() === themeBlocks.current[t].toLowerCase()), ACCENT_TOKENS.filter((t) => rootTokens[t].toLowerCase() !== themeBlocks.current[t].toLowerCase()).join());
  const PINNED = { '--brand': '#087E8B', '--brand-text': '#0B3954', '--brand-press': '#072c42', '--brand-soft': '#E0F5F7', '--accent': '#2DD4BF', '--accent-soft': '#E0F5F7', '--accent-pale': '#c0efef', '--focus': '#087e8b', '--line': '#d2e4e6', '--field-line': '#5E8784' };
  const moved = ACCENT_TOKENS.filter((t) => rootTokens[t]?.toLowerCase() !== PINNED[t]?.toLowerCase() || themeBlocks.current[t]?.toLowerCase() !== PINNED[t]?.toLowerCase());
  check(`the ${ACCENT_TOKENS.length} Current tokens are pinned to today's colors`, ACCENT_TOKENS.length === Object.keys(PINNED).length && !moved.length, moved.join());
  check('the four section labels default to the label color', SECTION_KEYS.length === 4 && ['news', 'features', 'youth', 'kids'].every((k) => rootTokens[`--sec-${k}`] === 'var(--brand-text)'));
  check('Current is today\'s teal and mint', tokens('current')['--brand'] === '#087E8B' && tokens('current')['--accent'] === '#2DD4BF' && tokens('current')['--brand-text'] === '#0B3954');
  check('no theme redefines navy ink, the neutrals or the type', !/\[data-theme[^{]*\{[^}]*--(ink|ink-2|ink-3|bg|surface|surface-2|serif|sans|accent-ink)\s*:/.test(css));
  check('no gradient anywhere in the public styles', PUBLIC_STYLES.every((f) => !/(linear|radial|conic)-gradient/.test(read(f))));

  /* Static pairs, per theme. Every theme, Current included, meets every threshold outright. */
  const table = {};
  for (const theme of THEME_KEYS) {
    const list = [...pairs(theme), ...sectionPairs(theme)];
    const bad = list.filter((p) => p.value < p.min);
    check(`${theme}: ${list.length} token pairs meet 4.5:1 for text and 3:1 for controls, focus and marks`, !bad.length, bad.map((p) => `${p.name} ${p.value.toFixed(2)} < ${p.min}`).join('; '));
    const lowest = (min) => list.filter((p) => p.min === min).sort((a, b) => a.value - b.value)[0];
    table[theme] = { staticText: lowest(4.5), staticUi: lowest(3) };
  }

  /* Section accents: one per section key, distinct also with color-vision deficiencies, and safe for unknown keys. */
  check('there is one section accent for every section in site.ts, and no other', JSON.stringify(Object.keys(accentBlock).sort()) === JSON.stringify(SECTION_KEYS.map((k) => `--sec-${k}`).sort()) && SECTION_KEYS.every((k) => css.includes(`[data-sec='${k}'] { --sec: var(--sec-${k}); }`)));
  check('an unknown section resets to the ordinary label color', /^\[data-sec\] \{ --sec: initial; \}$/m.test(css) && /\.kicker \{ color:var\(--sec,var\(--brand-text\)\); \}/.test(css));
  const apart = {};
  for (const mode of Object.keys(CVD)) {
    let least = Infinity, which = '';
    SECTION_KEYS.forEach((a, i) => SECTION_KEYS.slice(i + 1).forEach((b) => { const d = deltaE(accentBlock[`--sec-${a}`], accentBlock[`--sec-${b}`], mode); if (d < least) { least = d; which = `${a}/${b}`; } }));
    apart[mode] = `${which} ${least.toFixed(1)}`;
    check(`section accents stay apart with ${mode} vision (closest ${which}, delta E ${least.toFixed(1)})`, least >= 12);
    const worst = Math.min(...SECTION_KEYS.flatMap((k) => THEME_KEYS.flatMap((t) => [tokens(t)['--bg'], tokens(t)['--surface'], tokens(t)['--surface-2']].map((bg) => ratio(toSrgb(simulate(accentBlock[`--sec-${k}`], mode)), toSrgb(simulate(bg, mode)))))));
    check(`section labels stay at 4.5:1 with ${mode} vision (lowest ${worst.toFixed(2)})`, worst >= 4.5);
  }

  /* A color written outside the token blocks must be in the inventory: a new one fails here. */
  const found = Object.fromEntries(PUBLIC_STYLES.map((f) => [f, colorLiterals(read(f))]).filter(([, v]) => v.length).sort());
  if (process.env.WRITE_INVENTORY) fs.writeFileSync(INVENTORY, `${JSON.stringify(found, null, 1)}\n`);
  const inventory = JSON.parse(fs.readFileSync(INVENTORY, 'utf8'));
  const added = unlisted(inventory, found);
  check(`no new color is written out in the ${PUBLIC_STYLES.length} public style sources`, !added.length, whatToDo(added));
  const stylesheets = fs.readdirSync(path.join(ROOT, 'src/styles'));
  check('every stylesheet that is not the dashboard\'s is inventoried, churches.css included', stylesheets.filter((f) => !ADMIN_STYLE.test(f)).every((f) => PUBLIC_STYLES.includes(`src/styles/${f}`)) && PUBLIC_STYLES.includes('src/styles/churches.css'));
  const borrowed = PUBLIC_STYLES.filter((f) => !f.endsWith('.css') && [...read(f).matchAll(/styles\/([\w-]+\.css)/g)].some((m) => ADMIN_STYLE.test(m[1])));
  check('no public file imports a stylesheet the rule counts as the dashboard\'s', !borrowed.length, borrowed.join());
  const lent = PUBLIC_STYLES.filter((f) => f.endsWith('.astro') && [...read(f).matchAll(/from '[./]*\/(?:components\/)?(\w+\.astro)'/g)].some((m) => ADMIN_COMPONENT.test(m[1]) && fs.existsSync(path.join(ROOT, 'src/components', m[1]))));
  check('no public file imports a component the rule counts as the dashboard\'s', !lent.length, lent.join());
  const planted = (file, extra) => unlisted(inventory, { [file]: colorLiterals(read(file) + extra) }).length;
  check('self-check: the inventory catches a planted accent (hex, unknown var fallback, rgb, named, inline, in churches.css)', planted('src/styles/global.css', '\n.x { color: #2DD4BF; }') === 1 && planted('src/styles/authors.css', '\n.x { color: var(--nope, #0a7b7b); }') === 1 && planted('src/styles/issue-covers.css', '\n.x { border-color: rgb(1 2 3); }') === 1 && planted('src/components/StoryCard.astro', '\n<span style="color:teal">x</span>') === 1 && planted('src/styles/churches.css', '\n.x { color: #abc123; }') === 1);
  check('self-check: a fallback behind a known token and a repeat of a listed color are not new', planted('src/styles/authors.css', '\n.x { color: var(--brand, #ff00aa); border: 1px solid var(--line, rgb(9 9 9)); }') === 0 && planted('src/styles/churches.css', '\n.x { color: #6b7c82; }') === 0);
  check('there is no theme-color meta to keep in step', !PUBLIC_STYLES.some((f) => read(f).includes('theme-color')));
  check('emails keep their own colors (no token reaches them)', !/var\(--|themes|appearance/.test(read('src/lib/email.ts')));

  /* ===== servers: this build, and a build from before themes on a copy of the same data ===== */
  const playwright = findPlaywright('the browser checks and everything after them');
  if (!playwright) break run;
  const { chromium } = playwright;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  const drawing = await (await browser.newContext()).newPage();
  await seed(drawing);
  db.close(); fs.cpSync(DATA, OLD_DATA, { recursive: true }); db = openDatabase(DATA);
  check('the migration adds one table and leaves everything else alone', db.prepare("SELECT name FROM sqlite_master WHERE name='site_appearance'").get() && !db.prepare('SELECT 1 FROM site_appearance').get());
  const base = baseBuild(), oldRoot = base.root;
  if (!oldRoot) { const why = `SKIPPED: the identity and rollback checks, because ${base.skip}. They compare with a build from before issue #196 (set BASE_REF).`; console.log(why); notes.push(why); }
  let server = start(ROOT, PORT, DATA, 'new'); check('this build starts', await server.ready);
  let old = oldRoot && start(oldRoot, PORT + 1, OLD_DATA, 'base');
  if (old) check('the build from before themes starts on the same data', await old.ready);

  /* ===== Current is identical to today ===== */
  const feeds = ['/rss.xml', '/stories.json', '/api/navigation'];
  const identity = async (label) => {
    const differ = [];
    for (const url of [...PAGES, ...feeds]) {
      const a = await get(url.replace(/\?.*/, ''), null, {}, OLD), b = await get(url.replace(/\?.*/, ''));
      if (a.status !== b.status || normalize(a.text) !== normalize(b.text)) { let i = 0; const x = normalize(a.text), y = normalize(b.text); while (i < x.length && x[i] === y[i]) i++; differ.push(`${url} (${a.status}/${b.status}, ${a.text.length}/${b.text.length}) at ${i}: ${x.slice(i - 60, i + 60)} | ${y.slice(i - 60, i + 60)}`); };
    }
    check(`${label}: the HTML and feeds of ${PAGES.length + feeds.length} public addresses are the same as before themes`, !differ.length, differ.join('; '));
  };
  if (old) {
    await identity('nothing saved');
    check('the prerendered files are the same as before themes apart from asset hashes', Object.values(PRERENDERED).every((f) => normalize(fs.readFileSync(path.join(oldRoot, 'dist/client', f), 'utf8')) === normalize(fs.readFileSync(path.join(ROOT, 'dist/client', f), 'utf8'))));
    const styleDiffs = [], pixelDiffs = []; let states = 0, shots = 0;
    for (const width of [390, 1280]) {
      const ctx = await context({ viewport: { width, height: 900 } });
      const [a, b] = [await ctx.newPage(), await ctx.newPage()];
      const [ca, cb] = [await ctx.newCDPSession(a), await ctx.newCDPSession(b)];
      for (const c of [ca, cb]) { await c.send('DOM.enable'); await c.send('CSS.enable'); }
      for (const url of PAGES) {
        await a.goto(OLD + url, { waitUntil: 'networkidle' }); await b.goto(BASE + url, { waitUntil: 'networkidle' });
        for (const [state, classes] of Object.entries(FORCE)) {
          const both = [];
          for (const [p, c] of [[a, ca], [b, cb]]) {
            const { root } = await c.send('DOM.getDocument', { depth: -1 });
            const { nodeIds } = await c.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'a[href], button, summary, input, select, textarea, [tabindex]' });
            for (const nodeId of nodeIds) await c.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: classes });
            both.push((await p.evaluate(fingerprint)).join('\n'));
            for (const nodeId of nodeIds) await c.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
          }
          states++; if (both[0] !== both[1]) styleDiffs.push(`${width} ${url} ${state}`);
        }
        for (const p of [a, b]) await p.emulateMedia({ media: 'print' });
        states++; if ((await a.evaluate(fingerprint)).join('\n') !== (await b.evaluate(fingerprint)).join('\n')) styleDiffs.push(`${width} ${url} print`);
        for (const p of [a, b]) await p.emulateMedia({ media: 'screen' });
        const [x, y] = [await shot(a), await shot(b)];
        shots++; if (!x.equals(y)) { pixelDiffs.push(`${width} ${url}`); fs.writeFileSync(path.join(scratch, `diff-old-${shots}.png`), x); fs.writeFileSync(path.join(scratch, `diff-new-${shots}.png`), y); }
      }
      await ctx.close();
    }
    check(`Current: computed colors match before themes on every element, at rest, hovered, focused, pressed and in print (${states} page states)`, !styleDiffs.length, styleDiffs.join('; '));
    check(`Current: full-page screenshots are pixel identical (${shots} at 390 and 1280px)`, !pixelDiffs.length, `${pixelDiffs.join('; ')} see ${scratch}`);
    const ctx = await context(); const p = await ctx.newPage();
    await p.goto(`${BASE}/news/`); const before = (await p.evaluate(fingerprint)).join('\n'); await setLook(p, 'wheat', false);
    check('self-check: the style comparison notices a theme', (await p.evaluate(fingerprint)).join('\n') !== before);
    await ctx.close();
  }

  /* ===== saving: administrators, version, audit, cache ===== */
  let page = await get('/admin/appearance', 'admin');
  check('the appearance page offers the four themes, Current checked, accents off', page.status === 200 && THEME_KEYS.every((k) => new RegExp(`name="theme" value="${k}"`).test(page.text)) && /value="current"[^>]*checked|checked[^>]*value="current"/.test(page.text) && !/name="section_accents"[^>]*checked/.test(page.text) && page.headers.get('cache-control') === 'no-store');
  check('the sidebar links to it for administrators only', (await get('/admin', 'admin')).text.includes('href="/admin/appearance"') && !(await get('/admin', 'editor')).text.includes('href="/admin/appearance"'));
  for (const role of ['editor', 'contributor']) {
    const g = await get('/admin/appearance', role), p = await post('/admin/appearance', { version: '0', theme: 'wheat' }, role), v = await post('/admin/appearance/preview', { theme: 'wheat', page: 'home' }, role);
    check(`${role}: the page, saving and the preview are refused`, g.status === 403 && p.status === 403 && v.status === 403 && !db.prepare('SELECT 1 FROM site_appearance').get());
  }
  check('signed out: redirected to sign in, nothing saved', (await post('/admin/appearance', { version: '0', theme: 'wheat' }, null)).status === 302 && (await get('/admin/appearance')).status === 302 && !db.prepare('SELECT 1 FROM site_appearance').get());
  check('a cross-origin save or preview is blocked', (await post('/admin/appearance', { version: '0', theme: 'wheat' }, 'admin', { Origin: 'https://evil.example' })).status === 403 && (await post('/admin/appearance/preview', { theme: 'wheat' }, 'admin', { Origin: 'https://evil.example' })).status === 403);
  for (const bad of ['neon', '', 'Wheat', '"><script>']) check(`saving the theme ${JSON.stringify(bad)} is 400 and saves nothing`, (await post('/admin/appearance', { version: '0', theme: bad })).status === 400 && !db.prepare('SELECT 1 FROM site_appearance').get());
  check('saving Current over nothing saved changes nothing and writes no audit entry', (await save('current', false)).text.includes('No changes to save.') && saved().version === 0 && AUDIT_COUNT() === 0);

  const warm = async () => { for (const u of ['/', '/news/', '/stories/sample-story/', '/announcements/', '/issues/']) { await get(u); assert.equal((await get(u)).headers.get('x-page-cache'), 'hit', u); } };
  await warm();
  await save('wheat', false);
  check('a save is version 1 with one audit entry naming the theme', saved().version === 1 && saved().theme === 'wheat' && AUDIT_COUNT() === 1 && JSON.stringify(JSON.parse(db.prepare("SELECT detail FROM audit_log WHERE action='appearance.update'").get().detail)) === JSON.stringify({ version: 1, theme: 'wheat', sectionAccents: false }));
  const first = await get('/');
  check('the very next request is rendered again and carries the theme in the <html> tag', first.headers.get('x-page-cache') === 'miss' && htmlTag(first.text) === tagFor('wheat') && first.text.indexOf(tagFor('wheat')) < 40);
  const stale = await post('/admin/appearance', { version: '0', theme: 'brick' });
  check('a stale version is 409, shows the saved theme and saves nothing', stale.status === 409 && stale.text.includes('Someone else changed') && saved().theme === 'wheat' && saved().version === 1 && AUDIT_COUNT() === 1);
  check('saving the same choice again changes nothing', (await save('wheat', false)).text.includes('No changes to save.') && saved().version === 1 && AUDIT_COUNT() === 1);

  /* ===== every page carries the theme in the first bytes, prerendered ones included ===== */
  for (const [theme, accents] of [['wheat', false], ['cedar', true], ['brick', false], ['current', true]]) {
    await save(theme, accents);
    const wrong = [];
    for (const url of [...PAGES, '/submit', '/search', '/404.html', '/submit/index.html', '/stories/missing-story/', '/no-such/deeper/page']) { const r = await get(url.replace(/\?.*/, '')); if (htmlTag(r.text) !== tagFor(theme, accents)) wrong.push(`${url} ${htmlTag(r.text)}`); }
    check(`${theme}${accents ? ' with accents' : ''}: every public page, server or prerendered, and every 404 says so`, !wrong.length, wrong.join('; '));
  }
  await save('cedar', false);
  const stamped = await get('/submit/'), file = fs.readFileSync(path.join(ROOT, 'dist/client/submit/index.html'), 'utf8');
  check('a prerendered page is the built file with only the attribute added', stamped.text === file.replace('<html lang="en"', '<html lang="en" data-theme="cedar"') && stamped.headers.get('content-type').startsWith('text/html') && Number(stamped.headers.get('content-length')) === Buffer.byteLength(stamped.text) && stamped.headers.get('cache-control') === 'no-cache' && !stamped.headers.get('etag') && !stamped.headers.get('last-modified'));
  check('a browser holding the built page gets the themed one, not 304', (await get('/submit/', null, { 'If-Modified-Since': new Date(Date.now() + DAY).toUTCString(), 'If-None-Match': '*' })).status === 200);
  const head = await fetch(`${BASE}/search/`, { method: 'HEAD' });
  check('HEAD answers for a themed prerendered page without a body', head.status === 200 && Number(head.headers.get('content-length')) > 0);
  check('a query string does not lose the theme', htmlTag((await get('/search/?q=a&section=news')).text) === tagFor('cedar'));
  check('the 404 status stays 404', (await get('/no-such-page/')).status === 404 && (await get('/stories/missing-story/')).status === 404);
  const raw = async (p) => { const net = await import('node:net'); return new Promise((resolve) => { const s = net.connect(PORT, '127.0.0.1', () => s.end(`GET ${p} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`)); let out = ''; s.on('data', (d) => { out += d; }); s.on('close', () => resolve(out)); s.on('error', () => resolve(out)); }); };
  const escapes = await Promise.all(['/../server/entry.mjs', '/%2e%2e/server/entry.mjs', '/..%2f..%2fpackage.json', '/%00/index.html', '/submit/%2e%2e/%2e%2e/server/entry.mjs'].map(raw));
  check('path tricks get no file outside the built pages', escapes.every((r) => !r.includes('astro:node') && !r.includes('"dependencies"') && !/^HTTP\/1\.1 500/.test(r)));
  check('assets and feeds are untouched by the theme', !(await get('/favicon.svg')).text.includes('data-theme') && !(await get('/rss.xml')).text.includes('data-theme') && !(await get('/stories.json')).text.includes('wheat'));

  /* ===== what the browser paints, every theme, accents off and on ===== */
  const crawl = new Map(); // key: width|url|state|element -> per look
  const lows = Object.fromEntries(THEME_KEYS.map((t) => [t, { text: { value: 99 }, ui: { value: 99 }, border: { value: 99 } }]));
  const prepare = async (p, url, width) => {
    await p.mouse.move(0, 0); // a pointer left over a button by the last page would be a real hover
    await p.goto(BASE + url, { waitUntil: 'networkidle' });
    if (url === '/search/?q=sample') await p.locator('.search-result').first().waitFor();
    if (url.startsWith('/confirm/')) { await p.getByRole('button', { name: 'Confirm' }).click(); await p.locator('#confirm-status .notice').waitFor(); }
    if (url === '/submit/') { await p.locator('input[name=kind][value=event]').check(); }
    if (width === 390 && url === '/') await p.getByRole('button', { name: 'Open menu' }).click();
    if (url === '/stories/sample-story/') { const s = p.locator('.listen-settings summary'); if (await s.isVisible()) await s.click(); }
    await p.mouse.move(0, 0);
  };
  for (const accents of [false, true]) {
    await save('current', accents);
    for (const width of [390, 1280]) {
      const ctx = await context({ viewport: { width, height: 900 } }); const p = await ctx.newPage(); const cdp = await ctx.newCDPSession(p);
      await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
      for (const url of PAGES) {
        await prepare(p, url, width);
        for (const state of Object.keys(FORCE)) {
          for (const theme of THEME_KEYS) {
            await setLook(p, theme, accents);
            for (const hit of await audited(p, cdp, state)) {
              const k = `${width}|${url}|${state}|${hit.key}`, look = `${theme}${accents ? '+accents' : ''}`;
              (crawl.get(k) ?? crawl.set(k, {}).get(k))[look] = hit;
              const slot = hit.kind === 'control border' ? 'border' : hit.min === 4.5 ? 'text' : 'ui';
              if (hit.value < lows[theme][slot].value) lows[theme][slot] = { value: hit.value, what: `${url} ${state} ${hit.what}`, key: k, look };
            }
          }
        }
      }
      await ctx.close();
    }
  }
  const failures = Object.fromEntries(THEME_KEYS.map((t) => [t, []]));
  for (const [k, looks] of crawl) {
    const [width, url, state] = k.split('|');
    for (const [look, hit] of Object.entries(looks)) {
      if (hit.value < hit.min - 0.005) failures[look.split('+')[0]].push(`${width} ${url} ${state} ${look} ${hit.kind} ${hit.value.toFixed(2)} of ${hit.min}: ${hit.what}`);
    }
  }
  if (process.env.REPORT) fs.writeFileSync(process.env.REPORT, JSON.stringify({ failures }, null, 1));
  for (const theme of THEME_KEYS) check(`${theme}: nothing the browser paints (${crawl.size} element states, ${PAGES.length} pages, 390 and 1280px, rest, hover, focus, pressed, selected) is below 4.5:1 text or 3:1 marks`, !failures[theme].length, [...new Set(failures[theme])].slice(0, 25).join('\n     '));
  const kinds = new Set([...crawl.values()].flatMap((l) => Object.values(l).map((h) => h.kind)));
  check(`the crawl really reached text, icons, focus outlines, selected marks, card bars and field borders (${[...kinds].join(', ')})`, ['text', 'icon', 'focus outline', 'selected fill', 'selected underline', 'selected border', 'card bar', 'focused field border', 'menu underline', 'field text', 'control border'].every((k) => kinds.has(k)));
  {
    const ctx = await context(); const p = await ctx.newPage(); await p.goto(`${BASE}/stories/sample-story/`);
    await p.addStyleTag({ content: "[data-theme='wheat'] { --brand-text: #c9a96a; }" }); await setLook(p, 'wheat', false);
    check('self-check: the crawl flags a theme with a pale link color', (await p.evaluate(audit, { state: null })).some((h) => h.value < h.min));
    await ctx.close();
  }
  // Each bordered control on the public site was really measured, under Current and under the themes.
  const measuredIn = (keep) => [...new Set([...crawl.values()].flatMap((l) => Object.entries(l).filter(([look, h]) => keep(look) && h.kind === 'control border').map(([, h]) => h.what.replace(/ ".*$/, ''))))];
  const measured = measuredIn((look) => !look.startsWith('current'));
  const CONTROLS = { 'submit text field': /^input\. in \.field/, 'submit select': /^select\. in \.field/, 'submit text area': /^textarea\. in \.field/, 'type choice': /^label\. in \.type-choice/, 'search box': /^input\. in \.search-field/, 'search section select': /^select\. in \.search-field/,
    'listen button': /^button\. in \.listen$/, 'voice settings': /^summary\. in \.listen-settings/, 'listen select': /^select\. in \.listen-panel/, 'share link': /^a\. in \.share/, 'share button': /^button\. in \.share/, 'church search box': /^input\. in \.church-search/, 'board filter': /^button\. in \.board-filters/, 'board action link': /^a\. in \.board-actions/, 'carousel arrow': /^button\..* in \.photos-carousel-bar/, 'issue step': /^a\.issue-step/ };
  // The church search box keeps its own grey under Current (churches.css), so it is not one of the faint ones to measure.
  for (const [where, list, skip] of [['the themes', measured, []], ['Current', measuredIn((look) => look.startsWith('current')), ['church search box']]]) {
    const unmeasured = Object.entries(CONTROLS).filter(([name, re]) => !skip.includes(name) && !list.some((m) => re.test(m))).map(([name]) => name);
    check(`all ${Object.keys(CONTROLS).length - skip.length} kinds of bordered control were measured in ${where}`, !unmeasured.length, `missing: ${unmeasured.join(', ')}\n     measured: ${list.join(' | ')}`);
  }
  check('every theme, Current included, has resting control borders of 3:1 or more', THEME_KEYS.every((t) => lows[t].border.value >= 3 && lows[t].border.value < 99), THEME_KEYS.map((t) => `${t} ${lows[t].border.value.toFixed(2)}`).join());
  // The crawl keeps the stronger of a focused field's ring and border. Current's resting border is close to its focus
  // color, so the border change alone would not show: the ring has to be solid.
  {
    await save('current', false);
    const ctx = await context(); const p = await ctx.newPage();
    const rings = [];
    for (const [url, field] of [['/submit/', '#name'], ['/submit/', '#section'], ['/submit/', '#body'], ['/search/', '.search-form input']]) {
      await p.goto(BASE + url, { waitUntil: 'networkidle' });
      await p.locator(field).first().focus();
      rings.push(await p.locator(field).first().evaluate((el) => `${getComputedStyle(el).outlineStyle} ${getComputedStyle(el).outlineWidth} ${getComputedStyle(el).outlineColor}`));
    }
    check('Current: a focused field has a solid ring in the focus color', rings.every((r) => r === 'solid 2px rgb(8, 126, 139)'), rings.join(' | '));
    await ctx.close();
  }
  console.log('     lowest ratios per theme (painted, then from the tokens):');
  for (const t of THEME_KEYS) console.log(`       ${t.padEnd(8)} resting control border ${lows[t].border.value.toFixed(2)} [${lows[t].border.what}]`);
  for (const t of THEME_KEYS) console.log(`       ${t.padEnd(8)} text ${lows[t].text.value.toFixed(2)} [${lows[t].text.what}]\n                marks ${lows[t].ui.value.toFixed(2)} [${lows[t].ui.what}]\n                tokens: text ${table[t].staticText.value.toFixed(2)} (${table[t].staticText.name}), marks ${table[t].staticUi.value.toFixed(2)} (${table[t].staticUi.name})`);

  /* ===== preview: administrators, the real pages, nothing written, never public ===== */
  await save('current', false);
  const state = () => JSON.stringify(['site_appearance', 'audit_log', 'stories', 'drafts', 'homepage_layout'].map((t) => db.prepare(`SELECT * FROM ${t}`).all()));
  const publicBefore = [(await get('/')).text, (await get('/stories/sample-story/')).text];
  const before = state();
  const pHome = await post('/admin/appearance/preview', { theme: 'brick', section_accents: 'on', page: 'home' });
  const pStory = await post('/admin/appearance/preview', { theme: 'cedar', page: 'story', story: 'sample-story' });
  for (const [name, r, theme, accents, marker] of [['home page', pHome, 'brick', true, 'aria-label="Top stories"'], ['story', pStory, 'cedar', false, 'id="article-body"']]) {
    check(`preview of the ${name}: the real page in the staged theme with the banner, noindex and no-store`, r.status === 200 && htmlTag(r.text) === tagFor(theme, accents) && r.text.includes(marker) && r.text.includes('Preview: not saved.') && /<meta name="robots" content="noindex"/.test(r.text) && r.headers.get('cache-control') === 'no-store' && r.headers.get('x-robots-tag') === 'noindex' && !r.headers.get('x-page-cache'));
  }
  check('the previews wrote nothing: no setting, no audit entry, no story or draft change', state() === before);
  check('the public pages stay Current after the previews and hold no banner', (await get('/')).text === publicBefore[0] && (await get('/stories/sample-story/')).text === publicBefore[1] && !publicBefore.join('').includes('appearance-preview'));
  check('preview: opening the address goes back, an unknown theme is 400, a story that is not live is 404', (await get('/admin/appearance/preview', 'admin')).status === 303 && (await post('/admin/appearance/preview', { theme: 'neon', page: 'home' })).status === 400 && (await post('/admin/appearance/preview', { theme: 'wheat', page: 'story', story: 'nope' })).status === 404);

  /* ===== section accents ===== */
  {
    const ctx = await context(); const p = await ctx.newPage();
    const labels = () => p.evaluate(() => [...document.querySelectorAll('.kicker')].filter((k) => !k.querySelector('.sep')).map((k) => ({ text: k.textContent.trim(), color: getComputedStyle(k).color })));
    const colorOf = (key) => `rgb(${rgb(accentBlock[`--sec-${key}`]).join(', ')})`;
    await p.goto(`${BASE}/stories/sample-story/`);
    const off = await labels();
    check('accents off: every label on a story has the one label color', off.filter((l) => l.text === 'News' || l.text === 'Youth & Pathfinders').every((l) => l.color === 'rgb(11, 57, 84)'));
    check('accents off: additional section labels carry no new attribute', !(await get('/stories/sample-story/')).text.includes('data-sec="youth">Youth'));
    await save('current', true);
    await p.goto(`${BASE}/stories/sample-story/`);
    const on = await labels();
    check('accents on: the primary label and the additional section\'s label each take their own section color, with the name written out', on.find((l) => l.text === 'News')?.color === colorOf('news') && on.find((l) => l.text === 'Youth & Pathfinders')?.color === colorOf('youth'), JSON.stringify(on.slice(0, 6)));
    for (const s of SECTIONS) {
      await p.goto(`${BASE}/${s.key}/`);
      const got = await p.evaluate(() => ({ rule: getComputedStyle(document.querySelector('.page-head')).borderBottomColor, h1: document.querySelector('h1').textContent.trim(), chip: document.querySelector('.chip[aria-current]') && getComputedStyle(document.querySelector('.chip[aria-current]')).backgroundColor }));
      check(`accents on: the ${s.key} page shows its accent on the rule${s.areas ? ' and selected chip' : ''}, under its name`, got.rule === colorOf(s.key) && got.h1 === s.label && (!s.areas || got.chip === colorOf(s.key)), JSON.stringify(got));
    }
    await p.goto(`${BASE}/news/`);
    const unknown = await p.evaluate(() => { const box = document.querySelector('[data-sec=news]'); box.insertAdjacentHTML('beforeend', '<div data-sec="music"><span class="kicker" id="unknown">Music</span></div>'); return getComputedStyle(document.getElementById('unknown')).color; });
    check('an unknown section inside an accented one gets the ordinary label color', unknown === 'rgb(11, 57, 84)', unknown);
    await ctx.close();
  }

  /* ===== print: black on white under every theme ===== */
  {
    await save('current', true);
    const ctx = await context(); const p = await ctx.newPage();
    const painted = () => p.evaluate(() => [...document.querySelectorAll('body *')].filter((el) => el.checkVisibility() && [...el.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())).map((el) => { const c = getComputedStyle(el); return `${c.color} / ${c.backgroundColor}`; }));
    await p.emulateMedia({ media: 'print' });
    for (const url of ['/stories/sample-story/', '/stories/sample-event/', '/', '/news/', '/announcements/', '/issues/1/', '/submit/', '/churches/', '/churches/synthetic-church/']) {
      await p.goto(BASE + url, { waitUntil: 'networkidle' });
      for (const [theme, accents] of [['current', true], ['wheat', false], ['cedar', true], ['brick', true]]) {
        await setLook(p, theme, accents);
        const list = await painted(), bad = list.filter((c) => c !== 'rgb(0, 0, 0) / rgba(0, 0, 0, 0)');
        check(`print ${url} ${theme}${accents ? ' with accents' : ''}: white paper, and all ${list.length} pieces of text black with no fill behind`, list.length > 5 && !bad.length && await p.evaluate(() => getComputedStyle(document.body).backgroundColor) === 'rgb(255, 255, 255)', [...new Set(bad)].join('; '));
      }
    }
    await ctx.close();
  }

  /* ===== forced colors and more contrast ===== */
  await save('current', false);
  {
    const ctx = await context({ forcedColors: 'active', viewport: { width: 1280, height: 3600 } }); const p = await ctx.newPage(); const differ = [];
    // Pixels that differ by more than 2 levels in a channel (anti-aliased corners vary by 1 between two loads of one page).
    const differing = (a, b) => p.evaluate(async ([u, v]) => {
      const load = async (s) => { const i = new Image(); i.src = `data:image/png;base64,${s}`; await i.decode(); const k = document.createElement('canvas'); k.width = i.width; k.height = i.height; const g = k.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height); };
      const x = await load(u), y = await load(v); if (x.width !== y.width || x.height !== y.height) return -1;
      let n = 0; for (let i = 0; i < x.data.length; i += 4) if ([0, 1, 2].some((j) => Math.abs(x.data[i + j] - y.data[i + j]) > 2)) n++;
      return n;
    }, [a.toString('base64'), b.toString('base64')]);
    // A fresh load for each look, so only the theme differs (repainting a page in place moves a few edge pixels).
    const look = async (url, theme, accents) => {
      await p.goto(BASE + url, { waitUntil: 'networkidle' }); await setLook(p, theme, accents);
      await p.evaluate(async () => { for (const i of document.images) i.loading = 'eager'; await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); });
      return { styles: (await p.evaluate(() => [...document.querySelectorAll('html, body, body *')].map((el) => { const c = getComputedStyle(el); return [c.color, c.backgroundColor, c.borderTopColor, c.borderBottomColor, c.outlineColor, c.fill, c.stroke].join(); }))).join('\n'), png: await p.screenshot({ animations: 'disabled', caret: 'hide' }) };
    };
    for (const url of ['/', '/news/', '/stories/sample-story/', '/announcements/', '/submit/', '/churches/synthetic-church/']) {
      const base = await look(url, 'current', false);
      check(`forced colors really repaint ${url}`, await p.evaluate(() => getComputedStyle(document.body).color === 'rgb(0, 0, 0)' && getComputedStyle(document.body).backgroundColor === 'rgb(255, 255, 255)'));
      for (const theme of THEME_KEYS.slice(1)) { const got = await look(url, theme, true); if (got.styles !== base.styles) differ.push(`${url} ${theme} styles`); const off = await differing(base.png, got.png); if (off) differ.push(`${url} ${theme} ${off} pixels`); }
    }
    {
      const a = await look('/news/', 'current', false); await p.addStyleTag({ content: '.page-head { border-bottom: 3px solid Highlight !important; }' });
      check('self-check: the forced-colors comparison notices a changed rule', await differing(a.png, await p.screenshot({ animations: 'disabled', caret: 'hide' })) > 500);
    }
    check('forced colors: the pages look the same under every theme (the reader\'s colors win)', !differ.length, differ.join('; '));
    await p.goto(`${BASE}/news/`); await setLook(p, 'brick', true); await p.locator('.chip').first().focus(); await p.keyboard.press('Tab');
    check('forced colors: keyboard focus still has an outline', await p.evaluate(() => getComputedStyle(document.activeElement).outlineStyle !== 'none'));
    await ctx.close();
    const more = await context({ contrast: 'more' }); const q = await more.newPage(); await q.goto(`${BASE}/stories/sample-story/`);
    check('prefers-contrast: more is honoured by the browser and no theme drops below the thresholds', await q.evaluate(() => matchMedia('(prefers-contrast: more)').matches));
    for (const theme of THEME_KEYS.slice(1)) { await setLook(q, theme, true); const low = (await q.evaluate(audit, { state: null })).filter((h) => h.value < h.min); check(`prefers-contrast: more, ${theme}: a story has no low-contrast text`, !low.length, low.slice(0, 4).map((h) => h.what).join('; ')); }
    await more.close();
  }

  /* ===== no flash, no JavaScript, view transitions, the dashboard ===== */
  {
    await save('brick', false);
    const want = `rgb(${rgb(tokens('brick')['--brand-text']).join(', ')})`, probe = () => document.querySelector('.kicker') && getComputedStyle(document.querySelector('.kicker')).color;
    const off = await context({ javaScriptEnabled: false }); const p = await off.newPage();
    for (const url of ['/submit/', '/search/', '/confirm/', '/no-such-page/', '/']) { await p.goto(BASE + url); check(`without JavaScript ${url} is in the theme`, (await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--brand-text').trim())).toLowerCase() === tokens('brick')['--brand-text'].toLowerCase() && (url === '/' || await p.evaluate(probe) === want)); }
    await off.close();
    const ctx = await context({ reducedMotion: 'no-preference' }); const q = await ctx.newPage();
    // The value of the token at the very first frame of every page, as a reader would first see it.
    await q.addInitScript(() => { const seen = () => { if (document.body) sessionStorage.setItem('first', `${sessionStorage.getItem('first') ?? ''}|${location.pathname}=${getComputedStyle(document.documentElement).getPropertyValue('--brand-text').trim()}`); else requestAnimationFrame(seen); }; requestAnimationFrame(seen); });
    await q.goto(`${BASE}/news/`); await q.locator('.site-footer a[href="/youth/"]').first().click(); await q.waitForURL('**/youth/');
    await q.locator('a.btn[href="/submit/"]').first().click().catch(() => q.goto(`${BASE}/submit/`)); await q.waitForURL('**/submit/'); await delay(200);
    await q.locator('.site-footer a[href="/kids/"]').first().click(); await q.waitForURL('**/kids/'); await delay(200);
    const frames = (await q.evaluate(() => sessionStorage.getItem('first'))).split('|').filter(Boolean);
    check(`from a server page to a prerendered one and back, every first frame is already themed (${frames.length})`, frames.length >= 4 && frames.some((f) => f.startsWith('/submit')) && frames.every((f) => f.toLowerCase().endsWith(`=${tokens('brick')['--brand-text']}`.toLowerCase())), frames.join(' '));
    check('the transition\'s backdrop and header do not change between themes', !/::view-transition[^{]*\{[^}]*(--brand|--accent)/.test(read('src/styles/view-transitions.css')));
    await ctx.close();
    check('no inline script was added for themes', (await get('/submit/')).text.split('<script').length === fs.readFileSync(path.join(ROOT, 'dist/client/submit/index.html'), 'utf8').split('<script').length);

    const admin = await context({}, 'admin'); const a = await admin.newPage();
    const paint = async () => { const out = []; for (const url of ['/admin', '/admin/published', '/admin/homepage', '/admin/header-footer']) { await a.goto(BASE + url, { waitUntil: 'networkidle' }); out.push((await a.evaluate(fingerprint)).join('\n')); } return out; };
    await save('current', false); const plain = await paint();
    await save('cedar', true); const themed = await paint();
    check('the dashboard\'s colors are the same under a theme with section accents', plain.every((v, i) => v === themed[i]));
    check('no dashboard page carries the theme', !htmlTag((await get('/admin', 'admin')).text).includes('data-'));
    await admin.close();
  }

  /* ===== the appearance page: keyboard, no JavaScript, sizes, axe ===== */
  {
    await save('current', false);
    const ctx = await context({ javaScriptEnabled: false }, 'admin'); const p = await ctx.newPage();
    await p.goto(`${BASE}/admin/appearance`);
    await p.locator('input[name=theme][value=current]').focus(); await p.keyboard.press('ArrowRight');
    await p.locator('input[name=section_accents]').focus(); await p.keyboard.press('Space');
    await p.getByRole('button', { name: 'Save appearance' }).focus(); await p.keyboard.press('Enter');
    await p.waitForSelector('.admin-ok');
    check('without JavaScript and by keyboard: a theme and accents can be chosen and saved', saved().theme === 'wheat' && saved().section_accents === 1 && await p.locator('input[value=wheat]').isChecked());
    for (const [button, marker] of [[/Preview the home page/, '[aria-label="Top stories"]'], [/Preview this story/, '#article-body']]) {
      const [tab] = await Promise.all([ctx.waitForEvent('page'), p.getByRole('button', { name: button }).click()]);
      await tab.waitForSelector('.appearance-preview');
      check(`without JavaScript ${button.source} opens in a new tab`, await tab.locator(marker).count() > 0);
      await tab.close();
    }
    for (const width of [360, 390, 768, 1024, 1280]) {
      await p.setViewportSize({ width, height: 900 }); await p.goto(`${BASE}/admin/appearance`);
      const small = await p.evaluate(() => [...document.querySelectorAll('.appearance-editor :is(button, select, .theme-card, .appearance-check)')].filter((e) => { const r = e.getBoundingClientRect(); return r.width < 44 || r.height < 44; }).map((e) => e.className || e.tagName));
      check(`appearance page at ${width}px: targets at least 44px and no sideways scroll`, !small.length && await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), small.join(' '));
    }
    await ctx.close();
    if (process.env.AXE_JS) {
      const axe = fs.readFileSync(process.env.AXE_JS, 'utf8');
      const run = async (p) => { await p.evaluate(axe); return (await p.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'] })).violations.map((v) => ({ id: v.id, n: v.nodes.length, at: v.nodes.slice(0, 3).map((x) => x.target.join(' ')).join(', ') })))); };
      const admin = await context({}, 'admin'); const a = await admin.newPage();
      for (const width of [390, 1280]) { await a.setViewportSize({ width, height: 900 }); await a.goto(`${BASE}/admin/appearance`); const v = await run(a); check(`axe: the appearance page at ${width}px has no violations`, !v.length, JSON.stringify(v)); }
      await admin.close();
      const ctx2 = await context(); const q = await ctx2.newPage(); const worse = [];
      await save('current', false);
      for (const url of ['/', '/news/', '/stories/sample-story/', '/stories/sample-announcement/', '/announcements/', '/submit/', '/search/', '/churches/', '/issues/1/', '/authors/sample-writer/']) {
        await q.goto(BASE + url, { waitUntil: 'networkidle' }); const base = new Map((await run(q)).map((v) => [v.id, v.n]));
        for (const theme of THEME_KEYS.slice(1)) { await setLook(q, theme, true); for (const v of await run(q)) if (v.n > (base.get(v.id) ?? 0)) worse.push(`${url} ${theme} ${v.id} ${v.n} (${v.at})`); }
      }
      check('axe: no theme with section accents adds a violation on ten public pages', !worse.length, worse.join('; '));
      await ctx2.close();
    } else notes.push('SKIPPED: axe (set AXE_JS)');
  }

  if (process.env.SHOTS) await screenshots(process.env.SHOTS);

  /* ===== rollback to the build before themes, and forward again ===== */
  if (old) {
    await save('brick', true);
    await stop(old); await stop(server);
    old = start(oldRoot, PORT + 1, DATA, 'rolled back'); check('rollback: the older build starts on a database with a saved theme', await old.ready);
    const back = await Promise.all(['/', '/news/', '/stories/sample-story/', '/submit/', '/admin/login'].map((u) => get(u, null, {}, OLD)));
    check('rollback: its pages answer, without any theme', back.every((r) => r.status === 200 && htmlTag(r.text) === '<html lang="en">'), back.map((r) => r.status).join());
    check('rollback: its dashboard works', (await get('/admin', 'admin', {}, OLD)).status === 200 && (await get('/admin/homepage', 'admin', {}, OLD)).status === 200);
    await stop(old);
    server = start(ROOT, PORT, DATA, 'forward'); check('forward again: this build starts', await server.ready);
    check('forward again: the saved theme is still there, on server and prerendered pages', saved().theme === 'brick' && htmlTag((await get('/')).text) === tagFor('brick', true) && htmlTag((await get('/submit/')).text) === tagFor('brick', true));
  }

  /* ===== a built page never creates or migrates a database ===== */
  {
    const empty = path.join(scratch, 'empty'); fs.mkdirSync(empty);
    await stop(server); server = start(ROOT, PORT, empty, 'empty', '/favicon.svg'); check('a server starts on a brand new data folder', await server.ready);
    const built = await Promise.all(['/submit/', '/search/', '/confirm/', '/404.html'].map((u) => get(u)));
    check('on a brand new data folder the prerendered pages are served as built and nothing is created', built.every((r) => r.status === 200 && htmlTag(r.text) === '<html lang="en">') && !fs.existsSync(path.join(empty, 'imconnected.db')));
    await stop(server); server = start(ROOT, PORT, DATA, 'again'); check('the server starts again on the saved data', await server.ready);
  }

  /* ===== a locked database: built pages wait about 50 ms, then are served as built ===== */
  {
    await save('cedar', false); await stop(server);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close();
    const locked = path.join(scratch, 'locked'); fs.cpSync(DATA, locked, { recursive: true }); db = openDatabase(DATA);
    process.env.SCHEDULE_START_DELAY_MS = '600000'; // no background opener while the lock is measured
    server = start(ROOT, PORT, locked, 'locked', '/favicon.svg'); check('a server starts for the locked-database check', await server.ready);
    check('unlocked, the built page is themed', htmlTag((await get('/submit/')).text) === tagFor('cedar'));
    const lock = openDatabase(locked);
    lock.exec('PRAGMA locking_mode = EXCLUSIVE'); lock.exec('BEGIN EXCLUSIVE'); lock.exec('UPDATE site_appearance SET updated_at = updated_at'); lock.exec('COMMIT');
    let slowest = 0, asBuilt = true;
    for (let i = 0; i < 3; i++) { const t = performance.now(); const r = await get('/submit/'); slowest = Math.max(slowest, performance.now() - t); asBuilt &&= r.status === 200 && htmlTag(r.text) === '<html lang="en">'; }
    check(`with the database fully locked the page is served as built after a short wait (slowest ${Math.round(slowest)} ms)`, asBuilt && slowest < 400);
    lock.close();
    check('once unlocked it is themed again', htmlTag((await get('/submit/')).text) === tagFor('cedar'));
    delete process.env.SCHEDULE_START_DELAY_MS;
    await stop(server); server = start(ROOT, PORT, DATA, 'after lock'); check('the server starts again on the saved data', await server.ready);
  }

  /* ===== unreadable or unknown stored values read as Current ===== */
  const restart = async () => { await stop(server); server = start(ROOT, PORT, DATA, 'broken'); assert.ok(await server.ready); };
  db.prepare("UPDATE site_appearance SET theme='neon', section_accents=0").run(); await restart();
  const builtSubmit = fs.readFileSync(path.join(ROOT, 'dist/client/submit/index.html'), 'utf8');
  check('an unknown stored theme shows Current everywhere, and the file as built', htmlTag((await get('/')).text) === '<html lang="en">' && (await get('/submit/')).text === builtSubmit);
  const fix = await get('/admin/appearance', 'admin');
  check('the appearance page then offers Current and can save over it', fix.status === 200 && /value="current"[^>]*checked|checked[^>]*value="current"/.test(fix.text) && (await save('cedar', false)).status === 200 && saved().theme === 'cedar');
  db.exec('ALTER TABLE site_appearance RENAME TO site_appearance_gone'); await restart();
  const gone = [await get('/'), await get('/news/'), await get('/submit/'), await get('/no-such-page/'), await get('/admin/appearance', 'admin')];
  check('with the table unreadable the site still serves, as Current', gone[0].status === 200 && gone[1].status === 200 && gone[2].text === builtSubmit && gone[3].status === 404 && gone[4].status === 200 && htmlTag(gone[0].text) === '<html lang="en">');
  check('saving then fails with a message and no error page', (await post('/admin/appearance', { version: '0', theme: 'wheat' })).status === 400);

  console.log(`\n${checks} checks passed${failed.length ? `, ${failed.length} FAILED` : ''}`);
  for (const n of notes) console.log(n);
  if (failed.length) process.exitCode = 1;
} catch (err) {
  console.error(err.message ?? err);
  console.error(logs.slice(-15).join(''));
  console.log(`\n${checks} checks passed before the failure`);
  process.exitCode = 1;
} finally {
  for (const s of servers) if (s.exitCode === null) s.kill();
  await browser?.close();
  try { db?.close(); } catch { /* already closed */ }
  if (!process.env.KEEP_SCRATCH && !process.exitCode) fs.rmSync(scratch, { recursive: true, force: true });
}

/* ===== review screenshots (SHOTS=<dir>) ===== */
async function screenshots(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const views = { home: '/', section: '/news/', story: '/stories/sample-story/', announcement: '/stories/sample-announcement/', submit: '/submit/', search: '/search/?q=sample' };
  const looks = [...THEME_KEYS.map((t) => [t, t, false]), ['accents', 'current', true]];
  await save('current', false);
  for (const width of [390, 1280]) {
    const ctx = await context({ viewport: { width, height: 900 } }); const p = await ctx.newPage();
    for (const [look, theme, accents] of looks) {
      await save(theme, accents);
      for (const [name, url] of Object.entries(views)) { await p.goto(BASE + url, { waitUntil: 'networkidle' }); fs.writeFileSync(path.join(dir, `${name}-${width}-${look}.png`), await shot(p)); }
      if (accents) for (const key of SECTION_KEYS) { await p.goto(`${BASE}/${key}/`, { waitUntil: 'networkidle' }); fs.writeFileSync(path.join(dir, `accent-${key}-${width}.png`), await p.screenshot()); }
    }
    await ctx.close();
    // One contact sheet per page: the themes side by side, top of the page.
    const sheet = await (await browser.newContext()).newPage();
    for (const name of Object.keys(views)) {
      const images = looks.map(([look]) => ({ look, src: `data:image/png;base64,${fs.readFileSync(path.join(dir, `${name}-${width}-${look}.png`)).toString('base64')}` }));
      const column = width === 390 ? 390 : 620, height = width === 390 ? 1500 : 900;
      await sheet.setViewportSize({ width: images.length * (column + 16) + 16, height: height + 60 });
      await sheet.setContent(`<body style="margin:0;padding:8px;background:#888;display:flex;gap:16px;font:700 20px sans-serif">${images.map((i) => `<figure style="margin:0;width:${column}px"><figcaption style="padding:8px;background:#fff">${name} ${width}px: ${i.look}</figcaption><div style="height:${height}px;overflow:hidden;background:#fff"><img src="${i.src}" style="width:100%"></div></figure>`).join('')}</body>`, { waitUntil: 'load' });
      await sheet.screenshot({ path: path.join(dir, `sheet-${name}-${width}.png`) });
    }
    await sheet.context().close();
  }
  for (const width of [390, 1280]) {
    const ctx = await context({ viewport: { width, height: 900 } }, 'admin'); const p = await ctx.newPage();
    await save('current', false);
    await p.goto(`${BASE}/admin/appearance`, { waitUntil: 'networkidle' }); fs.writeFileSync(path.join(dir, `appearance-page-${width}.png`), await shot(p));
    await p.locator('input[name=theme][value=wheat]').check();
    for (const [button, name] of [[/Preview the home page/, 'preview-home'], [/Preview this story/, 'preview-story']]) {
      const [tab] = await Promise.all([ctx.waitForEvent('page'), p.getByRole('button', { name: button }).click()]);
      await tab.setViewportSize({ width, height: 900 }); await tab.waitForLoadState('networkidle'); fs.writeFileSync(path.join(dir, `${name}-${width}.png`), await tab.screenshot()); await tab.close();
    }
    await ctx.close();
  }
  console.log(`screenshots in ${dir}`);
}
