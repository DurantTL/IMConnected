#!/usr/bin/env node
// Story designs (issue #193): Standard, Feature and Photo essay. Built server on a throwaway DATA_DIR with synthetic stories
// and generated pictures; no external requests, no email, made-up tokens.
//   npm run build
//   BASE_DIST=<a build of origin/main> [PORT=5400] [SHOTS=<folder>] [PLAYWRIGHT_ROOT=/opt/node-tools] [CHROMIUM_PATH=...]
//     [CHROMIUM_NO_SANDBOX=1] [AXE_JS=<axe.min.js>] node scripts/test-story-designs.mjs
// BASE_DIST is a checkout of the release before this one with `npm run build` done (its folder holding dist/). It proves the
// existing database is safe, a Standard page is unchanged, and rolling back and forward keeps a chosen design. Without it
// those checks are reported as SKIPPED. Playwright is needed for the browser checks.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { designProblem, effectiveDesign, startsWithPlainLetter, DROP_CAP_MIN, storyDesignOrDefault, isStoryDesign } from '../src/lib/story-design.ts';
import { imageSizeOfBytes } from '../src/lib/image-size.ts';
import { findPlaywright } from './test-browser.mjs';
import { previewData } from './preview-answer.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 5400);
const BASE = `http://localhost:${PORT}`;
const BASE_DIST = process.env.BASE_DIST ? path.resolve(process.env.BASE_DIST) : '';
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
const AGENT = 'synthetic-design-agent-' + 'a'.repeat(40);
const PUBLISH = 'synthetic-design-publish-' + 'p'.repeat(40);
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-designs-'));
const WIDTHS = [360, 390, 768, 1024, 1280, 1600, 1920];
let passed = 0, fails = 0, server, browser;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) passed++; else fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + String(extra).slice(0, 600)}`); };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (v) => createHash('sha256').update(v).digest('hex');
const today = new Date().toISOString().slice(0, 10);

// ---- generated pictures (bands and a circle), never photographs ----
const crc = (bytes) => { let n = 0xffffffff; for (const b of bytes) { n ^= b; for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; } return (n ^ 0xffffffff) >>> 0; };
const chunk = (type, bytes) => { const d = Buffer.concat([Buffer.from(type), bytes]), len = Buffer.alloc(4), sum = Buffer.alloc(4); len.writeUInt32BE(bytes.length); sum.writeUInt32BE(crc(d)); return Buffer.concat([len, d, sum]); };
const pictures = new Map();
function picture(width, height, hue = 0) {
  const key = `${width}x${height}x${hue}`;
  if (pictures.has(key)) return pictures.get(key);
  const [r, g, b] = [[20, 110, 120], [200, 120, 50], [70, 90, 150], [90, 130, 70], [150, 80, 90], [60, 60, 110]][hue % 6];
  const pixels = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = y * (width * 3 + 1) + x * 3 + 1;
    const circle = (x - width * 0.32) ** 2 + (y - height * 0.45) ** 2 < (Math.min(width, height) * 0.24) ** 2;
    const stripe = ((x + y) / (width / 24) | 0) % 2 ? 14 : 0;
    const c = circle ? [245, 225, 150] : y > height * 0.72 ? [r >> 1, g >> 1, b >> 1] : [r + stripe, g + stripe, b + stripe];
    pixels[at] = c[0]; pixels[at + 1] = c[1]; pixels[at + 2] = c[2];
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
  pictures.set(key, png);
  return png;
}
const BIG = (hue = 0) => picture(1600, 1000, hue);
const SMALL = picture(640, 420, 1);
const TALL = picture(1200, 1700, 2);

const PARA = 'Members of a made-up congregation met for a made-up afternoon of service, sorting boxes, sharing a meal and singing together while the children drew pictures for neighbors who could not come.';
const BODY = [PARA, 'A second invented paragraph keeps the story going, long enough to show how the column reads on a phone and on a wide screen alike.', '## A synthetic heading', PARA].join('\n\n');

// ---- server ----
const env = (dir) => ({ ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dir, SITE_URL: BASE, AUTH_SECRET: 'synthetic-design-auth-' + 'x'.repeat(40),
  RESEND_API_KEY: '', EMAIL_API_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', TURNSTILE_SECRET_KEY: '', AGENT_API_TOKEN: AGENT, PUBLISH_TOKEN: PUBLISH,
  // The submit form's email domain check is answered locally: no network access.
  NODE_OPTIONS: '--require ' + path.join(ROOT, 'scripts/test-dns-preload.cjs') });
async function start(root = ROOT) {
  server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: root, env: env(scratch), stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(String(d))); server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { if ((await fetch(BASE + '/admin/login')).status === 200) return; } catch { /* starting */ } await delay(100); }
  throw new Error('server did not start: ' + logs.join('').slice(-2000));
}
const stop = async () => { if (server && server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); } };

const db = () => { const d = openDatabase(scratch); d.exec('PRAGMA busy_timeout = 5000'); return d; };
const q = (sql, ...a) => { const d = db(); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => { const d = db(); try { return d.prepare(sql).run(...a); } finally { d.close(); } };

const get = async (url, as) => { const r = await fetch(BASE + url, { redirect: 'manual', headers: as ? { Cookie: as.cookie } : {} }); return { status: r.status, text: await r.text(), headers: r.headers }; };
async function post(url, form, as, headers = {}) {
  let body = form;
  if (!(form instanceof FormData)) { body = new FormData(); for (const [k, v] of Object.entries(form)) for (const x of Array.isArray(v) ? v : [v]) body.append(k, x instanceof Blob ? x : String(x)); }
  const r = await fetch(BASE + url, { method: 'POST', redirect: 'manual', headers: { Origin: BASE, Cookie: as.cookie, ...headers }, body });
  const text = await r.text();
  let data = null; try { data = JSON.parse(text); } catch { /* a page or a redirect */ }
  return { status: r.status, text, data, location: r.headers.get('location') ?? '' };
}
const main = (html) => html.match(/<main[\s\S]*<\/main>/)?.[0] ?? '';
const article = (html) => html.match(/<article[\s\S]*?<\/article>/)?.[0] ?? '';
const articleClass = (html) => html.match(/<article class="([^"]*)"/)?.[1] ?? '';
const imgs = (html) => [...article(html).matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
const count = (hay, needle) => hay.split(needle).length - 1;

// ---- people and stories ----
// Realistic made-up headlines, so screenshots read like the site; nothing here is about a real person, church or event.
const HEADLINES = ['Neighbors share a harvest supper in the church hall', 'Pathfinders spend a rainy Saturday mending the food pantry shelves', 'A borrowed piano brings Friday evenings back to life', 'Children plant a pocket garden beside the school steps',
  'Volunteers sort winter coats before the first hard frost', 'Small country congregation opens its doors for blood drive', 'Summer camp kitchen gets a new roof with many hands', 'Youth choir learns its first anthem in three weeks'];
let headline = 0;
let admin, contributor;
function person(email, role) {
  const now = Date.now();
  const id = Number(run('INSERT INTO users(email,name,role,access,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)', email, 'Synthetic ' + role, role === 'admin' ? 'admin' : 'editor', role === 'contributor' ? 'contributor' : 'full', 'active', now, now).lastInsertRowid);
  const token = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)', sha(token), id, now, now, now + 3600_000);
  return { id, token, cookie: `__Host-imc_session=${token}` };
}
/** A story as an existing database holds it: row, photo rows and files. */
function seedStory(slug, photos, extra = {}) {
  const now = Date.now();
  const o = { title: HEADLINES[headline++ % HEADLINES.length], dek: 'Members and neighbors spent an afternoon together, and nobody wanted to be the first to leave.', body: BODY, layout: 'one', blocks: [], announcement: null, credit: 'Synthetic Photographer', ...extra };
  const paths = photos.map((p, i) => {
    const bytes = p.bytes ?? p;
    const rel = `stories/${slug}/${sha(Buffer.concat([bytes, Buffer.from(String(i))]))}.png`;
    fs.mkdirSync(path.join(scratch, 'media', 'stories', slug), { recursive: true });
    fs.writeFileSync(path.join(scratch, 'media', rel), bytes);
    return { rel, bytes, extra: p.bytes ? p : {} };
  });
  const url = (i) => `/media/${paths[i].rel}`;
  const blocks = typeof o.blocks === 'function' ? o.blocks(url) : o.blocks;
  const id = Number(run(`INSERT INTO stories (slug,title,dek,section,area,author,date,body,status,source,published_at,updated_at,draft,image,image_alt,photo_credit,photos,photo_alts,photo_layout,story_blocks,announcement)
    VALUES (?,?,?,'news','churches','Synthetic Author',?,?,'live','editor',?,?,0,?,?,?,?,?,?,?,?)`, slug, o.title, o.dek, today, o.body, now, now, paths[0] ? url(0) : null, paths[0] ? 'Made-up picture 1' : null, paths[0] ? o.credit : null,
    JSON.stringify(paths.slice(1).map((_, i) => url(i + 1))), JSON.stringify(paths.slice(1).map((_, i) => `Made-up picture ${i + 2}`)), o.layout, JSON.stringify(blocks), o.announcement ? JSON.stringify(o.announcement) : null).lastInsertRowid);
  paths.forEach((p, i) => run("INSERT INTO story_photos(story_id,position,kind,path,alt,sha256,bytes,focal_x,focal_y,zoom,fit,caption) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", id, i, i ? 'gallery' : 'lead', p.rel, `Made-up picture ${i + 1}`, sha(p.bytes), p.bytes.length, p.extra.focalX ?? 50, p.extra.focalY ?? 50, p.extra.zoom ?? 1, p.extra.fit ?? 'cover', p.extra.caption ?? ''));
  return { slug, photos: paths.map((_, i) => url(i)) };
}
const LAYOUTS = ['one', 'twoUp', 'heroGrid', 'mosaic', 'stack', 'carousel', 'threeUp'];
const setDesign = (slug, design, dropCap = 0) => run('UPDATE stories SET story_design = ?, drop_cap = ?, rev = rev + 1 WHERE slug = ?', design, dropCap, slug);
/** Pages are cached per process; a direct database write needs a restart to show. */
const restart = async () => { await stop(); await start(); };

// ---- the dashboard, as a person ----
const draftRow = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const storyRow = (slug) => one('SELECT * FROM stories WHERE slug = ?', slug);
/** The editor's own form: the stored values, then what is changed. Fields an older form lacks are simply not sent. */
const fieldsOf = (id, over = {}) => {
  const d = draftRow(id);
  return { version: d.updated_at, title: d.title, dek: d.dek, section: d.section, area: d.area, author: d.author, date: d.date, body: d.body, ...over };
};
const save = (id, over = {}, as = admin) => post(`/api/admin/drafts/${id}/save`, fieldsOf(id, over), as, { Accept: 'application/json' });
const publish = (id, as = admin) => post(`/api/admin/drafts/${id}/publish`, { version: draftRow(id).updated_at }, as);
async function newDraft(title, photos = [], over = {}, as = admin) {
  const made = await post('/api/admin/drafts/new', { kind: over.kind ?? 'story' }, as);
  const id = Number(made.location.match(/drafts\/(\d+)/)?.[1]);
  if (photos.length) {
    const form = new FormData();
    form.append('version', String(draftRow(id).updated_at)); form.append('op', 'upload');
    photos.forEach((p, i) => form.append('photos', new Blob([p]), `made-up-${i}.png`));
    await post(`/api/admin/drafts/${id}/photos`, form, as);
  }
  const { kind: _kind, ...fields } = over;
  await save(id, { title, author: 'Synthetic Author', body: BODY, date: today, ...fields }, as);
  return id;
}
const preview = async (id, over = {}) => { const r = await post(`/admin/drafts/${id}/preview`, fieldsOf(id, over), admin); const shown = previewData(r.status, r.text); return (shown.doc.match(/<p class="design-note"[^>]*>[\s\S]*?<\/p>/g) ?? []).join('') + shown.article; };
const editorPage = async (id, as = admin) => (await get(`/admin/drafts/${id}`, as)).text;
const designNote = (html) => html.match(/<p class="ed-design-note"[^>]*>([\s\S]*?)<\/p>/)?.[1].trim() ?? '';

run: try {
  // ================= the rules (pure) =================
  const good = { present: true, width: 1600, height: 1000 };
  check('rules: a large landscape first photo allows Feature and Photo essay', effectiveDesign('feature', false, good).design === 'feature' && effectiveDesign('photoEssay', false, good).design === 'photoEssay');
  check('rules: exactly 1200 x 675 is enough and one pixel less is not', designProblem(false, { present: true, width: 1200, height: 675 }) === null && designProblem(false, { present: true, width: 1199, height: 800 }) === 'too_small' && designProblem(false, { present: true, width: 1400, height: 674 }) === 'too_small');
  check('rules: zoom takes pixels away from the crop; a photo shown whole is not cropped', designProblem(false, { ...good, zoom: 1.5 }) === 'too_small' && designProblem(false, { ...good, width: 3000, height: 2000, zoom: 2 }) === null && designProblem(false, { present: true, width: 1300, height: 700, zoom: 3, fit: 'contain' }) === null);
  check('rules: upright and square photos, no photo, an inline first photo and an unknown size each have their own reason', designProblem(false, { present: true, width: 1400, height: 2000 }) === 'too_narrow' && designProblem(false, { present: true, width: 1600, height: 1600 }) === 'too_narrow' && designProblem(false, { present: false }) === 'no_photo' && designProblem(false, { ...good, inline: true }) === 'photo_inline' && designProblem(false, { present: true }) === 'unknown_size');
  check('rules: announcements and events are always Standard', effectiveDesign('feature', true, good).design === 'standard' && effectiveDesign('photoEssay', true, good).problem === 'announcement');
  check('rules: a stored unknown value reads as Standard; only the three values may be saved', storyDesignOrDefault('gallery') === 'standard' && storyDesignOrDefault(null) === 'standard' && !isStoryDesign('gallery') && ['standard', 'feature', 'photoEssay'].every(isStoryDesign));
  const LONG = 'Members of a made-up congregation met for an afternoon of service, sorting boxes and sharing a meal while the children drew pictures for neighbors who could not come along.';
  check('drop cap: only a paragraph starting with a plain letter', startsWithPlainLetter(`<p>${LONG}</p>`) && startsWithPlainLetter(`<p>\u00c9mile said ${LONG}</p>`) && startsWithPlainLetter(`<div class="story-module story-module-text" data-module-id="a"><p>${LONG}</p></div>`)
    && [`<p>"${LONG}</p>`, `<p>\u201c${LONG}</p>`, `<p>&quot;${LONG}</p>`, `<p>1,200 ${LONG}</p>`, `<h2>Heading</h2><p>${LONG}</p>`, `<ul><li>${LONG}</li></ul>`, `<figure class="story-inline-photo"></figure><p>${LONG}</p>`, `<p><a href="/x">Link</a> ${LONG}</p>`, `<p><strong>Bold</strong> ${LONG}</p>`, `<blockquote><p>${LONG}</p></blockquote>`, ''].every((h) => !startsWithPlainLetter(h)));
  check(`drop cap: a first paragraph shorter than ${DROP_CAP_MIN} characters has none, however many tags or entities it holds`, !startsWithPlainLetter('<p>Yes.</p>') && !startsWithPlainLetter(`<p>Yes.</p><p>${LONG}</p>`) && !startsWithPlainLetter(`<p>${'a'.repeat(DROP_CAP_MIN - 1)}</p>`) && startsWithPlainLetter(`<p>${'a'.repeat(DROP_CAP_MIN)}</p>`)
    && !startsWithPlainLetter(`<p>A <a href="https://example.invalid/${'long'.repeat(60)}">link</a> &amp; more.</p>`));

  // ================= an existing database =================
  const older = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-designs-old-'));
  const migrations = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));
  const before047 = migrations.filter((m) => m.name < '047');
  {
    const d = openDatabase(older);
    runMigrations(d, before047);
    d.prepare("INSERT INTO stories (slug,title,section,author,date,body,status,source,published_at,updated_at) VALUES('old','Old','news','Synthetic','2026-01-01','Text','live','editor',1,1)").run();
    d.prepare("INSERT INTO drafts (status,source,section,created_at,updated_at) VALUES('new','editor','news',1,1)").run();
    const rev = d.prepare('SELECT rev FROM stories').get().rev;
    runMigrations(d, migrations);
    const s = d.prepare('SELECT story_design, drop_cap, rev FROM stories').get(), dr = d.prepare('SELECT story_design, drop_cap FROM drafts').get();
    check('migration 047 on an existing database: every row is Standard without being rewritten', s.story_design === 'standard' && s.drop_cap === 0 && s.rev === rev && dr.story_design === 'standard' && dr.drop_cap === 0, JSON.stringify([s, dr]));
    d.close();
    fs.rmSync(older, { recursive: true, force: true });
  }

  // ================= a Standard page is the same as before this change =================
  {
    const d = openDatabase(scratch);
    runMigrations(d, BASE_DIST ? before047 : migrations);
    d.prepare("INSERT INTO app_state(key,value,updated_at) VALUES('git_adopted_at','synthetic',?)").run(Date.now());
    d.close();
  }
  const four = [BIG(0), { bytes: BIG(1), caption: 'Made-up caption two' }, BIG(2), BIG(3)];
  const standard = [];
  for (const layout of LAYOUTS) standard.push(seedStory(`std-${layout.toLowerCase()}`, four, { layout }));
  standard.push(seedStory('std-inline', four, { body: `${PARA}\n\n{{photo 2 left}}\n\n${PARA}\n\n{{photo 3 wide}}\n\n${PARA}` }));
  standard.push(seedStory('std-lead-inline', four, { body: `${PARA}\n\n{{photo 1}}\n\n${PARA}` }));
  standard.push(seedStory('std-modules', four, { blocks: (url) => [{ id: 't', type: 'text', text: PARA }, { id: 'i', type: 'image', url: url(1), alt: 'Made-up picture 2' }] }));
  standard.push(seedStory('std-crop', [{ bytes: BIG(4), focalX: 20, zoom: 1.4 }]));
  standard.push(seedStory('std-contain', [{ bytes: TALL, fit: 'contain', caption: 'Whole picture' }]));
  standard.push(seedStory('std-nophoto', []));
  standard.push(seedStory('std-flyer', [TALL], { announcement: { kind: 'event', eventDate: '2027-05-01', location: 'Synthetic Hall', links: [] } }));

  let baseMains = null;
  if (BASE_DIST) {
    await start(BASE_DIST);
    baseMains = new Map();
    for (const s of standard) baseMains.set(s.slug, main((await get(`/stories/${s.slug}/`)).text));
    await stop();
  }
  await start();
  admin = person('design-admin@example.invalid', 'admin');
  contributor = person('design-contributor@example.invalid', 'contributor');
  if (baseMains) {
    for (const s of standard) {
      const now = main((await get(`/stories/${s.slug}/`)).text);
      check(`Standard is unchanged from the previous release: ${s.slug}`, now.length > 500 && now === baseMains.get(s.slug), `${now.length} vs ${baseMains.get(s.slug).length}`);
    }
  } else console.log('SKIPPED  comparison with the previous release (set BASE_DIST)');

  // ================= the choice in the editor =================
  const draft = await newDraft('A picnic table for the new playground', [BIG(0), BIG(1), BIG(2), BIG(3)]);
  let page = await editorPage(draft);
  const group = page.match(/<details class="ed-group" data-group="design"[\s\S]*?<\/details>/)?.[0] ?? '';
  check('criterion 1: the Settings tab has a Story design group with the three choices, Standard chosen, all in the draft form', ['standard', 'feature', 'photoEssay'].every((v) => new RegExp(`<input form="draft-form" type="radio" name="storyDesign" value="${v}"`).test(group)) && /value="standard" checked/.test(group) && (group.match(/<input/g).length === (group.match(/<input form="draft-form"/g)?.length ?? 0)));
  check('criterion 3: a new dashboard draft is Standard', draftRow(draft).story_design === 'standard' && draftRow(draft).drop_cap === 0);
  check('criterion 5: a suitable photo leaves no warning', designNote(page) === '', designNote(page));

  let res = await save(draft, { storyDesign: 'feature', dropCap: ['0', '1'] });
  check('a design and drop cap are saved', res.status === 200 && draftRow(draft).story_design === 'feature' && draftRow(draft).drop_cap === 1, res.text);
  res = await save(draft, { dek: 'Saved by an older form' });
  check('criterion 3: a save without the fields (an older form) keeps the design and drop cap', res.status === 200 && draftRow(draft).story_design === 'feature' && draftRow(draft).drop_cap === 1 && draftRow(draft).dek === 'Saved by an older form');
  const version = draftRow(draft).updated_at;
  res = await save(draft, { storyDesign: 'gallery' });
  check('an unknown design is refused and nothing changes (strict on save)', res.status === 400 && draftRow(draft).updated_at === version && draftRow(draft).story_design === 'feature', `${res.status} ${res.text}`);
  res = await save(draft, { storyDesign: 'photoEssay', version: version - 1 });
  check('a stale version is a 409 and keeps the design', res.status === 409 && draftRow(draft).story_design === 'feature');
  res = await post(`/api/admin/drafts/${draft}/save`, fieldsOf(draft, { storyDesign: 'photoEssay', dropCap: '0' }), admin, { Accept: 'text/html' });
  check('without JavaScript the native form post saves the design and can turn the drop cap off', res.status === 303 && /n=saved/.test(res.location) && draftRow(draft).story_design === 'photoEssay' && draftRow(draft).drop_cap === 0, `${res.status} ${res.location}`);
  res = await save(draft, { storyDesign: 'feature' }, contributor);
  check('permissions: a Contributor cannot choose a design for a draft that is not theirs', res.status >= 400 && draftRow(draft).story_design === 'photoEssay', String(res.status));
  const mine = await newDraft('Synthetic contributor story', [BIG(0)], {}, contributor);
  res = await save(mine, { storyDesign: 'feature' }, contributor);
  check('permissions: a Contributor chooses the design of their own draft', res.status === 200 && draftRow(mine).story_design === 'feature', res.text);

  // ---- preview ----
  let doc = await preview(draft, { storyDesign: 'feature', dropCap: '1' });
  check('criterion 2: the private preview shows Feature (opening photo, drop cap, the other photos), from the unsaved form', /<article class="article design-feature has-drop-cap"/.test(doc) && /class="design-opener"/.test(doc) && count(doc, '<img ') === 4 && draftRow(draft).story_design === 'photoEssay');
  doc = await preview(draft, { storyDesign: 'photoEssay' });
  check('criterion 2: the private preview shows Photo essay', /<article class="article design-essay"/.test(doc) && /<section class="essay-photos"/.test(doc) && count(doc, '<img ') === 4);
  doc = await preview(draft, { storyDesign: 'standard' });
  check('the Standard preview is the ordinary story page', /<article class="article"/.test(doc) && !doc.includes('design-opener') && count(doc, '<img ') === 4);

  // ---- revisions ----
  await save(draft, { storyDesign: 'feature', dropCap: '1' });
  await save(draft, { storyDesign: 'standard', dropCap: '0' });
  let revisions = JSON.parse((await get(`/api/admin/drafts/${draft}/revisions`, admin)).text).revisions;
  res = await post(`/api/admin/drafts/${draft}/revisions`, { version: draftRow(draft).updated_at, revisionId: revisions[0].id }, admin);
  check('criterion 4: restoring a revision brings back its design and drop cap', res.status === 200 && draftRow(draft).story_design === 'feature' && draftRow(draft).drop_cap === 1, res.text);
  revisions = JSON.parse((await get(`/api/admin/drafts/${draft}/revisions`, admin)).text).revisions;
  const payload = JSON.parse(one('SELECT payload FROM draft_revisions WHERE id = ?', revisions[0].id).payload);
  delete payload.fields.storyDesign; delete payload.fields.dropCap;
  run('UPDATE draft_revisions SET payload = ? WHERE id = ?', JSON.stringify(payload), revisions[0].id);
  res = await post(`/api/admin/drafts/${draft}/revisions`, { version: draftRow(draft).updated_at, revisionId: revisions[0].id }, admin);
  check('a revision saved before designs existed restores as Standard', res.status === 200 && draftRow(draft).story_design === 'standard' && draftRow(draft).drop_cap === 0, res.text);

  // ---- publish, live edit, reopen, bulk edit ----
  await save(draft, { storyDesign: 'feature', dropCap: '1' });
  res = await publish(draft);
  const slug = draftRow(draft).slug;
  check('criterion 4: publishing carries the design to the story', /n=published/.test(res.location) && storyRow(slug)?.story_design === 'feature' && storyRow(slug)?.drop_cap === 1, res.location);
  let live = await get(`/stories/${slug}/`);
  check('criterion 1: the published page is the Feature design with the drop cap', live.status === 200 && articleClass(live.text) === 'article design-feature has-drop-cap' && /class="design-opener"/.test(live.text), articleClass(live.text));
  let feed = JSON.parse((await get('/stories.json')).text);
  const item = (f, s) => f.stories?.find((x) => x.id === s) ?? f.items?.find((x) => x.id === s);
  check('criterion 4: /stories.json carries storyDesign (added; version unchanged), standard for others', item(feed, slug)?.storyDesign === 'feature' && item(feed, 'std-one')?.storyDesign === 'standard' && item(feed, 'std-flyer')?.storyDesign === 'standard' && feed.version === 1 && item(feed, slug).photoLayout === 'one', JSON.stringify(item(feed, slug)));
  const rss = await get('/rss.xml');
  check('RSS still renders and carries no design markup', rss.status === 200 && rss.text.includes(`/stories/${slug}/`) && !rss.text.includes('design-'));
  res = await post('/api/admin/stories/edit', { slug }, admin);
  check('criterion 4: reopening a published story keeps its design', res.location === `/admin/drafts/${draft}` && draftRow(draft).story_design === 'feature' && draftRow(draft).drop_cap === 1);
  await save(draft, { title: 'Synthetic feature, edited while live' });
  await publish(draft);
  check('criterion 4: publishing a live edit keeps the design', storyRow(slug).story_design === 'feature' && storyRow(slug).drop_cap === 1 && storyRow(slug).title.endsWith('while live'));
  res = await post('/admin/bulk', { action: 'editstory', step: 'run', slug: [slug], tick_date: '1', e_date: '2026-11-02' }, admin);
  check('criterion 3: bulk editing the live story keeps the design', storyRow(slug).date === '2026-11-02' && storyRow(slug).story_design === 'feature' && storyRow(slug).drop_cap === 1, res.text.slice(0, 200));
  await save(mine, { storyDesign: 'photoEssay' }, contributor);
  res = await post('/admin/bulk', { action: 'edit', step: 'run', id: [mine], [`v_${mine}`]: draftRow(mine).updated_at, tick_date: '1', e_date: '2026-11-03' }, admin);
  check('criterion 3: bulk editing a draft keeps the design', draftRow(mine).date === '2026-11-03' && draftRow(mine).story_design === 'photoEssay', res.text.slice(0, 200));

  // ================= the other clients =================
  const agentPost = (url, body) => fetch(BASE + url, { method: 'POST', headers: { Authorization: `Bearer ${AGENT}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, data: await r.json() }));
  res = await agentPost('/api/agent/stories', { title: 'Synthetic agent story', section: 'news', area: 'churches', author: 'Synthetic Agent', body: BODY, sourceUrl: 'https://example.invalid/post-1', storyDesign: 'feature', dropCap: true });
  check('criterion 3: an agent story is Standard, even when it asks for a design', res.status === 201 && draftRow(res.data.id).story_design === 'standard' && draftRow(res.data.id).drop_cap === 0, JSON.stringify(res));
  res = await agentPost('/api/agent/stories/reopen', { slug, requestId: 'synthetic-design-1', changes: { storyDesign: 'standard' } });
  check('the agent cannot set a design on reopen', res.status === 400 && draftRow(draft).story_design === 'feature', JSON.stringify(res));
  res = await agentPost('/api/agent/stories/reopen', { slug, requestId: 'synthetic-design-2', changes: { title: 'Synthetic title from the agent' } });
  check('criterion 3: an agent reopen keeps the design', res.status < 300 && draftRow(draft).title === 'Synthetic title from the agent' && draftRow(draft).story_design === 'feature' && draftRow(draft).drop_cap === 1, JSON.stringify(res));

  const submission = new FormData();
  for (const [k, v] of Object.entries({ name: 'Synthetic Sender', email: 'sender@e2e-mail.com', church: 'Synthetic Church', section: 'news', area: 'churches', title: 'Synthetic form story', dek: '', photoCredit: '', caption: '', body: `${PARA} ${PARA}`, consent: 'yes', website: '', t: Date.now() - 10000, storyDesign: 'feature' })) submission.append(k, String(v));
  let r = await fetch(BASE + '/api/submit', { method: 'POST', headers: { Origin: BASE, Accept: 'application/json' }, body: submission });
  check('criterion 3: a submitted story is Standard', r.status === 200 && one("SELECT story_design FROM drafts WHERE source = 'form'")?.story_design === 'standard', `${r.status} ${await r.text()}`);

  const studio = (title) => fetch(BASE + '/api/publish', { method: 'POST', headers: { Authorization: `Bearer ${PUBLISH}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ newsletter: { name: 'Synthetic', issueDate: today }, stories: [{ ref: 'a', title, section: 'news', area: 'conference', author: 'Studio Author', body: 'Studio text, plain and synthetic.', storyDesign: 'feature' }] }) }).then(async (x) => ({ status: x.status, data: await x.json() }));
  res = await studio('Synthetic studio story');
  const studioSlug = res.data.stories?.[0]?.slug;
  check('criterion 3: a Studio story is Standard', res.status === 200 && storyRow(studioSlug).story_design === 'standard' && one('SELECT story_design FROM drafts WHERE slug = ?', studioSlug).story_design === 'standard', JSON.stringify(res));
  setDesign(studioSlug, 'photoEssay', 1);
  run('UPDATE drafts SET story_design = ? WHERE slug = ?', 'standard', studioSlug);
  res = await studio('Synthetic studio story');
  check('criterion 3: publishing again from Studio keeps the chosen design (and the closed draft agrees)', res.status === 200 && storyRow(studioSlug).story_design === 'photoEssay' && storyRow(studioSlug).drop_cap === 1 && one('SELECT story_design FROM drafts WHERE slug = ?', studioSlug).story_design === 'photoEssay', JSON.stringify([res, storyRow(studioSlug).story_design]));

  // ---- the import script ----
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-designs-md-'));
    const md = (extra) => `---\ntitle: "Synthetic hand story"\nsection: news\narea: churches\nauthor: "Synthetic Author"\ndate: 2026-10-05\n${extra}featured: false\ndraft: false\n---\nA synthetic story written by hand.\n`;
    const imp = (extra, ...args) => { fs.writeFileSync(path.join(dir, 'zz-hand.md'), md(extra)); return spawnSync('node', ['scripts/import-git-stories.mjs', '--dir', dir, '--public', dir, '--apply', ...args], { cwd: ROOT, env: { ...process.env, DATA_DIR: scratch }, encoding: 'utf8' }); };
    let out = imp('');
    check('criterion 3: an imported story without a design is Standard', out.status === 0 && storyRow('zz-hand')?.story_design === 'standard', out.stdout + out.stderr);
    setDesign('zz-hand', 'feature', 1);
    out = imp('dek: "New summary"\n', '--force');
    check('criterion 3: importing again (--force) keeps the chosen design', out.status === 0 && storyRow('zz-hand').dek === 'New summary' && storyRow('zz-hand').story_design === 'feature' && storyRow('zz-hand').drop_cap === 1, out.stdout + out.stderr);
    out = imp('storyDesign: photoEssay\n', '--force');
    check('a hand-written design is imported', storyRow('zz-hand').story_design === 'photoEssay', out.stdout);
    out = imp('storyDesign: gallery\n', '--force');
    check('an unknown design in a file is an error and changes nothing', out.status !== 0 && storyRow('zz-hand').story_design === 'photoEssay', out.stdout + out.stderr);
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // ================= fallback =================
  const reasons = [
    ['no photo', await newDraft('Neighbors swap garden seedlings', [], { storyDesign: 'feature' }), /no photo yet/],
    ['a small photo', await newDraft('Pathfinders rebuild a trail footbridge', [SMALL], { storyDesign: 'feature' }), /640 × 420 pixels\) is too small/],
    ['an upright photo', await newDraft('A quilt for every new family', [TALL], { storyDesign: 'photoEssay' }), /upright or nearly square/],
    ['the first photo inside the text', await newDraft('Bread baking returns on Thursdays', [BIG(0), BIG(1)], { storyDesign: 'photoEssay', body: `${PARA}\n\n{{photo 1}}\n\n${PARA}` }), /inside the story text/],
    ['an event', await newDraft('Community health fair this spring', [BIG(0)], { storyDesign: 'feature', announcementKind: 'event', eventDate: '2027-05-01' }), /always use Standard/],
  ];
  for (const [what, id, words] of reasons) {
    const html = await editorPage(id);
    check(`criterion 5 and 6: the editor explains the fallback for ${what}`, words.test(designNote(html)) && /Readers will see Standard/.test(designNote(html)), designNote(html));
    const shown = await preview(id);
    check(`the preview shows Standard and says why for ${what}`, /Shown as Standard/.test(shown) && words.test(shown) && !shown.includes('class="design-opener"'));
    await publish(id);
    const out = await get(`/stories/${draftRow(id).slug}/`);
    check(`criterion 5: the page falls back to Standard for ${what}, keeping the choice`, out.status === 200 && articleClass(out.text) === 'article' && !article(out.text).includes('design-opener') && storyRow(draftRow(id).slug).story_design !== 'standard', `${out.status} ${articleClass(out.text)}`);
  }
  const eventSlug = draftRow(reasons[4][1]).slug;
  const eventPage = (await get(`/stories/${eventSlug}/`)).text;
  check('criterion 6: an event keeps its whole flyer and /stories.json says standard', /class="story-flyer"/.test(eventPage) && /object-fit:contain/.test(eventPage) && item(JSON.parse((await get('/stories.json')).text), eventSlug)?.storyDesign === 'standard');
  const linked = seedStory('linked-photo', [], {});
  run("UPDATE stories SET image='https://example.invalid/far.jpg', image_alt='Far', story_design='feature', rev=rev+1 WHERE slug='linked-photo'");

  // ================= every photo exactly once =================
  const designed = [];
  for (const design of ['feature', 'photoEssay']) {
    const tag = design === 'feature' ? 'f' : 'e';
    const photos = [{ bytes: BIG(0), caption: 'Caption one' }, { bytes: BIG(1), caption: 'Caption two' }, { bytes: picture(1400, 900, 2), caption: 'Caption three', focalX: 10, zoom: 1.3 }, { bytes: TALL, caption: 'Caption four' }];
    for (const layout of LAYOUTS) designed.push(seedStory(`${tag}-${layout.toLowerCase()}`, photos, { layout }));
    designed.push(seedStory(`${tag}-inline`, photos, { body: `${PARA}\n\n{{photo 2 left}}\n\n${PARA}\n\n{{photo 3 full}}\n\n${PARA}` }));
    designed.push(seedStory(`${tag}-gallerymarker`, photos, { body: `${PARA}\n\n{{gallery 2-3 columns=2}}\n\n${PARA}` }));
    designed.push(seedStory(`${tag}-modules`, photos, { blocks: (url) => [{ id: 't', type: 'text', text: PARA }, { id: 'i', type: 'image', url: url(2), alt: 'Made-up picture 3', placement: 'wide' }, { id: 's', type: 'section', columns: 2, content: [[{ id: 'a', type: 'text', text: PARA }], [{ id: 'b', type: 'text', text: PARA }]] }] }));
    designed.push(seedStory(`${tag}-one-photo`, [photos[0]]));
    designed.push(seedStory(`${tag}-contain`, [{ bytes: BIG(3), fit: 'contain', caption: 'Caption one' }, { bytes: TALL, fit: 'contain', caption: 'Caption two' }]));
    for (const s of designed.filter((x) => x.slug.startsWith(`${tag}-`))) setDesign(s.slug, design, 1);
  }
  await restart();
  check('a photo linked from another site cannot be measured: Standard', articleClass((await get(`/stories/${linked.slug}/`)).text) === 'article');
  for (const s of designed) {
    const html = (await get(`/stories/${s.slug}/`)).text;
    const used = imgs(html);
    const want = s.photos.slice().sort();
    const captions = q('SELECT caption FROM story_photos p JOIN stories s ON s.id = p.story_id WHERE s.slug = ? AND caption <> \'\'', s.slug).map((x) => x.caption);
    const ok = articleClass(html).startsWith('article design-') && JSON.stringify(used.slice().sort()) === JSON.stringify(want) && used[0] === s.photos[0]
      && captions.every((c) => count(article(html), `>${c}<`) === 1) && count(article(html), 'Synthetic Photographer') === 1
      && s.photos.every((p) => count(article(html), `href="${p}"`) === 1);
    check(`criterion 7: every photo once, with caption, credit and full-size link: ${s.slug}`, ok, `${articleClass(html)} imgs=${used.length}/${want.length} captions=${captions.map((c) => count(article(html), `>${c}<`))} credit=${count(article(html), 'Synthetic Photographer')}`);
  }
  const essayHtml = (await get('/stories/e-mosaic/')).text;
  check('Photo essay: the other photos follow the text, one after another, in order, whatever the layout', !article(essayHtml).includes('data-photo-layout') && essayHtml.indexOf('id="article-body"') < essayHtml.indexOf('class="essay-photos"') && JSON.stringify(imgs(essayHtml)) === JSON.stringify(designed.find((s) => s.slug === 'e-mosaic').photos), JSON.stringify([imgs(essayHtml), article(essayHtml).includes('data-photo-layout'), essayHtml.indexOf('id="article-body"'), essayHtml.indexOf('class="essay-photos"')]));
  check('Feature keeps the chosen photo layout for the other photos', /data-photo-layout="mosaic"/.test((await get('/stories/f-mosaic/')).text));
  check('Feature and Photo essay keep the crop and focal settings', /object-position:10% 50%;scale:1\.3/.test(essayHtml) && /object-position:10% 50%;scale:1\.3/.test((await get('/stories/f-one/')).text));

  // ---- unreadable stored modules ----
  const unreadable = designed.find((s) => s.slug === 'f-modules').slug;
  run("UPDATE stories SET story_blocks = ?, rev = rev + 1 WHERE slug = ?", JSON.stringify([{ id: 'x', type: 'from-the-future' }]), unreadable);
  await restart();
  const fromBody = (await get(`/stories/${unreadable}/`)).text;
  check('unreadable modules: the page still renders from the body, in its design, with every photo', fromBody.includes('A second invented paragraph') && articleClass(fromBody).startsWith('article design-feature') && imgs(fromBody).length === 4);

  // ================= in the browser =================
  const playwright = findPlaywright('the browser checks and everything after them');
  if (!playwright) break run;
  const { chromium } = playwright;
  // Scrollbars are kept (headless hides them by default), so "no sideways scroll" means something beside an edge-to-edge photo.
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, ignoreDefaultArgs: ['--hide-scrollbars'], args: process.env.CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : [] });
  const open = async (width, url, options = {}, init) => {
    const context = await browser.newContext({ viewport: { width, height: options.height ?? 900 }, javaScriptEnabled: options.js !== false, reducedMotion: options.motion ?? 'reduce' });
    await context.route('**/*', (route) => (new URL(route.request().url()).origin === BASE ? route.continue() : route.abort()));
    if (options.admin) await context.addCookies([{ name: '__Host-imc_session', value: admin.token, domain: 'localhost', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' }]);
    if (init) await context.addInitScript(init);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(BASE + url);
    return { context, page, errors };
  };
  const loadAll = (page) => page.evaluate(async () => {
    const images = [...document.querySelectorAll('img')];
    images.forEach((i) => { i.loading = 'eager'; });
    await Promise.all(images.map((i) => (i.complete ? null : new Promise((done) => { i.onload = i.onerror = done; }))));
    await Promise.all(images.map((i) => i.decode().catch(() => {}))); // decoded before a screenshot
  });

  // ---- real encoders, for the size reader ----
  {
    const { context, page } = await open(400, '/submit/');
    const made = await page.evaluate(() => ['image/jpeg', 'image/webp'].map((type) => { const c = document.createElement('canvas'); c.width = 1234; c.height = 567; c.getContext('2d').fillRect(0, 0, 100, 100); return c.toDataURL(type).split(',')[1]; }));
    const [jpg, webp] = made.map((b) => Buffer.from(b, 'base64'));
    // Rotation metadata: the reader must report what this browser shows (only Chromium is checked).
    const small = await page.evaluate(() => ['image/jpeg', 'image/png', 'image/webp'].map((type) => { const c = document.createElement('canvas'); c.width = 40; c.height = 20; c.getContext('2d').fillRect(0, 0, 10, 10); return c.toDataURL(type).split(',')[1]; }));
    const [j, p, w] = small.map((b) => Buffer.from(b, 'base64'));
    const tiff = (o) => Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, o === null ? 0x0f : 0x12, 0, 3, 0, 0, 0, 1, 0, o ?? 1, 0, 0, 0, 0, 0, 0]);
    const app1 = (o) => { const t = tiff(o); return Buffer.concat([Buffer.from([0xff, 0xe1, 0, t.length + 8]), Buffer.from('Exif\0\0'), t]); };
    const withJpeg = (...list) => Buffer.concat([j.subarray(0, 2), ...list.map(app1), j.subarray(2)]);
    const withPng = (at, ...chunks) => Buffer.concat([p.subarray(0, at), ...chunks, p.subarray(at)]);
    const exifChunk = (o) => chunk('eXIf', tiff(o));
    const vp8x = Buffer.alloc(18); vp8x.write('VP8X'); vp8x.writeUInt32LE(10, 4); vp8x[8] = 0x08; vp8x.writeUIntLE(39, 12, 3); vp8x.writeUIntLE(19, 15, 3);
    const inner = w.subarray(12);
    const riffBody = Buffer.concat([vp8x, inner.toString('latin1', 0, 4) === 'VP8X' ? inner.subarray(18) : inner, Buffer.from('EXIF'), Buffer.from([tiff(6).length, 0, 0, 0]), tiff(6)]);
    const riff = Buffer.alloc(12); riff.write('RIFF'); riff.writeUInt32LE(riffBody.length + 4, 4); riff.write('WEBP', 8);
    const cases = [
      ['JPEG rotated', 'jpeg', withJpeg(6)], ['JPEG, two EXIF blocks (rotated first)', 'jpeg', withJpeg(6, 1)], ['JPEG, two EXIF blocks (rotated second)', 'jpeg', withJpeg(1, 6)], ['JPEG, first EXIF without orientation', 'jpeg', withJpeg(null, 6)],
      ['PNG eXIf before the image', 'png', withPng(33, exifChunk(6))], ['PNG eXIf after the image', 'png', withPng(p.length - 12, exifChunk(6))], ['PNG, two eXIf', 'png', withPng(33, exifChunk(1), exifChunk(6))],
      ['WebP with EXIF rotation', 'webp', Buffer.concat([riff, riffBody])],
    ];
    for (const [name, type, bytes] of cases) {
      const natural = await page.evaluate(([b64, t]) => new Promise((done) => { const i = new Image(); i.onload = () => done([i.naturalWidth, i.naturalHeight]); i.onerror = () => done(null); i.src = `data:image/${t};base64,${b64}`; }), [bytes.toString('base64'), type]);
      const got = imageSizeOfBytes(bytes);
      check(`image size matches the browser: ${name}`, !!natural && got?.width === natural[0] && got?.height === natural[1], `${JSON.stringify(got)} browser ${natural}`);
    }
    const size = (b) => JSON.stringify(imageSizeOfBytes(b));
    check('image size: PNG, JPEG and WebP as the browser encodes them', size(BIG(0)) === '{"width":1600,"height":1000}' && size(jpg) === '{"width":1234,"height":567}' && size(webp) === '{"width":1234,"height":567}', `${size(jpg)} ${size(webp)}`);
    const box = (type, ...parts) => { const body = Buffer.concat(parts); const head = Buffer.alloc(8); head.writeUInt32BE(body.length + 8); head.write(type, 4, 'latin1'); return Buffer.concat([head, body]); };
    const ispe = (w, h) => { const b = Buffer.alloc(12); b.writeUInt32BE(w, 4); b.writeUInt32BE(h, 8); return box('ispe', b); };
    const avif = (...extra) => Buffer.concat([box('ftyp', Buffer.from('avif\0\0\0\0avifmif1', 'latin1')), box('meta', Buffer.alloc(4), box('iprp', box('ipco', ispe(160, 90), ispe(1920, 1080), ...extra)))]);
    check('image size: AVIF, its rotation, and nothing for a broken file', size(avif()) === '{"width":1920,"height":1080}' && size(avif(box('irot', Buffer.from([1])))) === '{"width":1080,"height":1920}' && imageSizeOfBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4])) === null && imageSizeOfBytes(randomBytes(64)) === null);
    await context.close();
  }

  // ---- layout at every width, links, touch targets, axe ----
  const axe = process.env.AXE_JS ? fs.readFileSync(process.env.AXE_JS, 'utf8') : '';
  if (!axe) console.log('SKIPPED  axe (set AXE_JS)');
  setDesign('std-one', 'standard');
  for (const width of WIDTHS) {
    const column = {};
    for (const url of ['/stories/std-one/', '/stories/f-one/', '/stories/e-one/', '/stories/e-inline/', '/stories/f-inline/', '/stories/e-modules/', '/stories/e-contain/']) {
      const { context, page, errors } = await open(width, url);
      await loadAll(page);
      const m = await page.evaluate(() => {
        const rect = (s) => document.querySelector(s)?.getBoundingClientRect();
        const links = [...document.querySelectorAll('.article img')].map((img) => { const a = img.closest('a'); const box = img.getBoundingClientRect(); return { same: a?.getAttribute('href') === img.getAttribute('src'), w: box.width, h: box.height, natural: img.naturalWidth }; });
        const figure = rect('.design-opener'), caption = rect('.design-opener figcaption'), heading = rect('.article-heading'), frame = document.querySelector('.design-opener-frame');
        const outside = [...document.querySelectorAll('.article *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && !e.closest('.photos-track, .sr-only') && !(e.tagName === 'IMG' && getComputedStyle(e.parentElement).overflow !== 'visible') /* a zoomed photo is clipped by its link */ && (b.left < -0.5 || b.right > document.documentElement.clientWidth + 0.5); }).map((e) => e.className || e.tagName);
        return { over: document.documentElement.scrollWidth - document.documentElement.clientWidth, outside, client: document.documentElement.clientWidth, scrollbar: innerWidth - document.documentElement.clientWidth, links, prose: rect('.article .prose')?.width, opener: rect('.design-opener-frame'), figure, caption, heading, radius: frame && parseFloat(getComputedStyle(frame).borderTopLeftRadius), dek: parseFloat(getComputedStyle(document.querySelector('.article .dek')).fontSize), title: parseFloat(getComputedStyle(document.querySelector('.article h1')).fontSize),
          clipped: [...document.querySelectorAll('.article :is(h1,.dek,figcaption,p)')].filter((e) => e.scrollWidth > e.clientWidth + 1).length, essay: [...document.querySelectorAll('.essay-photo img')].map((i) => [i.getBoundingClientRect().width, i.naturalWidth, i.getBoundingClientRect().height]) };
      });
      column[url] = m;
      check(`${width}px ${url}: no sideways scroll, nothing cut, every photo shown and linked to its full file`, m.over <= 0 && m.outside.length === 0 && m.scrollbar > 0 && m.clipped === 0 && m.links.length > 0 && m.links.every((l) => l.same && l.natural > 0 && l.w >= 44 && l.h >= 44) && errors.length === 0, JSON.stringify({ over: m.over, outside: m.outside.slice(0, 4), scrollbar: m.scrollbar, clipped: m.clipped, errors, bad: m.links.filter((l) => !l.same || !l.natural) }));
      if (m.essay.length) check(`${width}px ${url}: essay photos are never enlarged and fit the screen height`, m.essay.every(([w, natural, h]) => w <= natural + 1 && h <= 900), JSON.stringify(m.essay));
      if (axe && (width === 390 || width === 1280)) {
        await page.addScriptTag({ content: axe });
        const found = await page.evaluate(async () => (await window.axe.run(document.querySelector('.article'), { resultTypes: ['violations'] })).violations.map((v) => `${v.id}: ${v.nodes[0]?.target}`));
        check(`axe ${width}px ${url}: no violations in the story`, found.length === 0, found.join('; '));
      }
      await context.close();
    }
    const s = column['/stories/std-one/'], f = column['/stories/f-one/'], e = column['/stories/e-one/'];
    const full = Math.min(f.client, 1600), ratio = width >= 1024 ? 2 : 16 / 9;
    check(`${width}px: Feature's opening photo runs edge to edge up to 1600px, then stays centred at 1600`, Math.abs(f.opener.width - full) < 1 && Math.abs(f.opener.left - (f.client - full) / 2) < 1 && (f.client > 1600 ? f.radius > 0 : f.radius === 0), JSON.stringify({ w: f.opener.width, left: f.opener.left, client: f.client, radius: f.radius }));
    check(`${width}px: it is ${width >= 1024 ? '2:1' : '16:9'}`, Math.abs(f.opener.width / f.opener.height - ratio) < 0.03, `${f.opener.width}x${f.opener.height}`);
    const column960 = Math.min(f.heading.width, f.client);
    check(`${width}px: the caption lines up with the header column, not the window edge`, Math.abs(f.caption.left - f.heading.left) < 1 && Math.abs(f.caption.width - column960) < 1 && f.caption.left > 8, JSON.stringify([f.caption.left, f.caption.width, f.heading.left, f.heading.width]));
    check(`${width}px: Feature has a clearly larger headline and summary than Standard`, f.title >= s.title * (width >= 1024 ? 1.4 : 1.01) && f.dek >= s.dek * (width >= 1024 ? 1.3 : 1.05), `${s.title}/${s.dek} ${f.title}/${f.dek}`);
    check(`${width}px: Photo essay has a text column no wider than Standard, narrower from 768px`, e.prose <= s.prose + 0.5 && (width < 768 || e.prose < s.prose - 40) && (width < 768 || e.opener.width > e.prose + 100), `${s.prose} ${e.prose} ${e.opener.width}`);
  }
  {
    const { context, page } = await open(390, '/stories/e-one/');
    await page.click('.design-opener-frame');
    const viewer = await page.evaluate(() => ({ open: document.querySelector('dialog[open]') !== null, src: document.querySelector('dialog[open] img')?.getAttribute('src'), text: document.querySelector('dialog[open]')?.textContent }));
    check('the photo viewer opens on the opening photo and counts every photo once', viewer.open && viewer.src === BASE + designed.find((d) => d.slug === 'e-one').photos[0] && /1\s*(of|\/)\s*4/.test(viewer.text), JSON.stringify(viewer));
    await context.close();
  }

  // ---- long titles and the wide crop ----
  const long140 = 'Intergenerational neighborhood volunteers reorganize an extraordinarily overcrowded community pantry before winter arrives in the river valley';
  seedStory('long-title', [BIG(0), BIG(1)], { title: long140 });
  seedStory('long-word', [BIG(0)], { title: 'Intergenerational Pathfinders' });
  seedStory('focal', [{ bytes: BIG(2), focalX: 30, focalY: 80, zoom: 1.2 }]);
  seedStory('whole', [{ bytes: BIG(3), fit: 'contain' }]);
  const address = 'https://example.invalid/communityhealthfairregistrationanddetails';
  seedStory('address-feature', [BIG(0)], { dek: address });
  seedStory('address-essay', [BIG(1)], { dek: address });
  for (const slugName of ['long-title', 'long-word', 'focal', 'whole', 'address-feature']) setDesign(slugName, 'feature');
  setDesign('address-essay', 'photoEssay');
  await restart();
  check('a 140-character title is the test title', long140.length >= 140);
  for (const slugName of ['address-feature', 'address-essay']) {
    const { context, page } = await open(320, `/stories/${slugName}/`);
    const m = await page.evaluate(() => ({ design: /design-(feature|essay)/.exec(document.querySelector('.article').className)?.[1], page: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
    check(`320px ${slugName}: a long web address in the summary doesn't scroll the page sideways`, m.design === slugName.split('-')[1] && m.page <= 0, JSON.stringify(m));
    await context.close();
  }
  for (const width of [360, 390, 768, 1024, 1280]) {
    for (const slugName of ['long-title', 'long-word']) {
      const { context, page } = await open(width, `/stories/${slugName}/`);
      const m = await page.evaluate(() => {
        const h1 = document.querySelector('.article h1'), node = h1.firstChild, split = [];
        for (const match of node.textContent.matchAll(/\S+/g)) { const range = document.createRange(); range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length); if (range.getClientRects().length > 1) split.push(match[0]); }
        return { split, over: h1.scrollWidth - h1.clientWidth, page: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      check(`${width}px ${slugName}: the headline neither splits a word nor overflows`, m.split.length === 0 && m.over <= 0 && m.page <= 0, JSON.stringify(m));
      await context.close();
    }
  }
  {
    const { context, page } = await open(1280, '/stories/focal/');
    const style = await page.locator('.design-opener img').evaluate((i) => { const c = getComputedStyle(i); return [c.objectPosition, c.scale, c.transformOrigin, c.objectFit, i.parentElement.getBoundingClientRect().width / i.parentElement.getBoundingClientRect().height]; });
    check('the 2:1 opening photo keeps the saved focal point and zoom', style[0] === '30% 80%' && style[1] === '1.2' && style[3] === 'cover' && Math.abs(style[4] - 2) < 0.02, JSON.stringify(style));
    await context.close();
    const whole = await open(1280, '/stories/whole/');
    const fit = await whole.page.locator('.design-opener img').evaluate((i) => [getComputedStyle(i).objectFit, i.parentElement.getBoundingClientRect().width / i.parentElement.getBoundingClientRect().height]);
    check('a photo shown whole is not cropped in the wide frame', fit[0] === 'contain' && Math.abs(fit[1] - 2) < 0.02, JSON.stringify(fit));
    await whole.context.close();
  }

  // ---- Photo essay: nothing enlarged, nothing cropped for a focal point alone ----
  {
    const tiny = picture(300, 200, 3);
    seedStory('essay-crops', [BIG(0), { bytes: tiny, focalX: 20 }, { bytes: TALL, focalX: 80, focalY: 10 }, { bytes: picture(300, 200, 4), zoom: 1.5 }, { bytes: picture(300, 200, 5), fit: 'contain' }, { bytes: TALL, zoom: 1.2 }]);
    setDesign('essay-crops', 'photoEssay');
    await restart();
    const { context, page } = await open(1280, '/stories/essay-crops/');
    await loadAll(page);
    const m = await page.locator('.essay-photo').evaluateAll((list) => list.map((f) => { const a = f.querySelector('a').getBoundingClientRect(), i = f.querySelector('img'); return { framed: f.classList.contains('is-framed'), w: a.width, h: a.height, nw: i.naturalWidth, nh: i.naturalHeight, scale: getComputedStyle(i).scale }; }));
    const same = (x) => Math.abs(x.w / x.h - x.nw / x.nh) < 0.02;
    check('Photo essay: a moved focal point alone crops nothing and never enlarges', m.length === 5 && [m[0], m[1]].every((x) => !x.framed && same(x) && x.w <= x.nw + 0.5), JSON.stringify(m.slice(0, 2)));
    check('Photo essay: a zoomed or whole-photo frame is never wider than the photo, and zoom crops inside the photo\u2019s own shape', m.slice(2).every((x) => x.framed && x.w <= x.nw + 0.5) && m[2].scale === '1.5' && m[4].scale === '1.2' && same(m[4]) && Math.abs(m[3].w / m[3].h - 1.5) < 0.02 && m.every((x) => x.h <= 900), JSON.stringify(m.slice(2)));
    await context.close();
  }

  // ---- the editor's note after each save, and the preview beside it ----
  {
    const inText = `${PARA}\n\n{{photo 1}}\n\n${PARA}`;
    const id = await newDraft('A borrowed piano brings Friday evenings back', [BIG(0), BIG(1)], { storyDesign: 'feature', body: inText });
    const { context, page, errors } = await open(1280, `/admin/drafts/${id}`, { admin: true });
    const note = () => page.locator('#design-note').textContent();
    const said = () => page.evaluate(() => document.getElementById('design-announce')?.textContent ?? '(no live region)');
    const saveNow = async () => { const answered = page.waitForResponse((r) => r.url().endsWith(`/drafts/${id}/save`)); await page.locator('#save-btn').click(); const body = await (await answered).json(); await delay(100); return body; };
    check('note: a first photo placed in the text is said on load, and nothing is announced yet', /inside the story text/.test(await note()) && await said() === '');
    await page.locator('#f-body').fill(`${PARA}\n\n${PARA}`);
    let answer = await saveNow();
    check('note: removing the photo line and saving clears it, announces it, and the preview agrees', await note() === '' && /can be used now/.test(await said()) && answer.design?.problem === null && !/Shown as Standard/.test(await preview(id)), `${await note()} | ${await said()}`);
    await page.evaluate(() => { const e = document.getElementById('design-announce'); if (e) e.textContent = ''; });
    await page.locator('input[name="title"]').fill('A borrowed piano brings Friday evenings back to life');
    await saveNow();
    check('note: a save that changes nothing about the design announces nothing', await said() === '' && await note() === '');
    await page.locator('#f-body').fill(inText);
    await saveNow();
    check('note: typing the photo line in and saving shows it again, announces it, and the preview agrees', /inside the story text/.test(await note()) && /inside the story text/.test(await said()) && /inside the story text/.test(await preview(id)), await note());
    // On a Standard story the note may change, but nothing is announced about designs the writer didn't choose.
    await page.evaluate(() => { document.querySelector('input[name="storyDesign"][value="standard"]').click(); });
    await saveNow();
    check('note: on a Standard story the note stays visible and nothing is announced', /can’t be used yet/.test(await note()) && await said() === '', `${await note()} | ${await said()}`);
    await page.evaluate(() => { document.querySelector('input[name="storyDesign"][value="feature"]').click(); });
    check('note: choosing Feature again announces why it can’t be used', /inside the story text/.test(await said()), await said());
    // Image modules.
    // The builder keeps the hidden list and the text projection together; here both are set as it would set them.
    const modules = async (list) => { await page.locator('#story-blocks').evaluate((el, v) => { el.value = v; document.getElementById('f-body').value = JSON.parse(v).filter((b) => b.text).map((b) => b.text).join('\n\n'); el.form.dispatchEvent(new Event('input', { bubbles: true })); }, JSON.stringify(list)); const saved = await saveNow(); if (!saved.ok) check('note: the module save is accepted', false, saved.error); };
    const lead = one('SELECT id FROM draft_photos WHERE draft_id = ? ORDER BY position', id).id;
    const text = { id: 't', type: 'text', text: PARA };
    await modules([text]);
    check('note: a module story without the first photo has none', await note() === '', await note());
    await modules([text, { id: 'i', type: 'image', photoId: lead, alt: 'Made-up picture' }]);
    check('note: an image module showing the first photo brings it up, and the preview agrees', /inside the story text/.test(await note()) && /inside the story text/.test(await preview(id, { storyBlocks: draftRow(id).story_blocks })), await note());
    await modules([text]);
    check('note: removing that module clears it', await note() === '', await note());
    check('note: no script errors', errors.length === 0, errors.join());
    await context.close();

    // Photo operations reload the page: the note is the server's.
    const ops = await newDraft('Children plant a pocket garden', [BIG(0), SMALL], { storyDesign: 'feature' });
    const photo = await open(1280, `/admin/drafts/${ops}`, { admin: true });
    photo.page.on('dialog', (d) => d.accept());
    check('note: none for a large first photo', await photo.page.locator('#design-note').textContent() === '');
    const [first, second] = q('SELECT id FROM draft_photos WHERE draft_id = ? ORDER BY position', ops).map((p) => p.id);
    const operate = async (op) => { await photo.page.locator(`button[form="photo-form"][value="${op}"]`).first().evaluate((b) => { b.closest('details')?.setAttribute('open', ''); for (let d = b.parentElement; d; d = d.parentElement) if (d.tagName === 'DETAILS') d.open = true; }); const next = photo.page.waitForNavigation(); await photo.page.locator(`button[form="photo-form"][value="${op}"]`).first().evaluate((b) => b.click()); await next; };
    await operate(`lead:${second}`);
    check('note: making a small photo the first one shows it', /too small/.test(await photo.page.locator('#design-note').textContent()), await photo.page.locator('#design-note').textContent());
    await operate(`lead:${first}`);
    check('note: and making the large one first again clears it', await photo.page.locator('#design-note').textContent() === '');
    await operate(`delete:${first}`);
    check('note: deleting the large first photo shows it again', /too small/.test(await photo.page.locator('#design-note').textContent()));
    await photo.context.close();
  }

  // ---- without JavaScript ----
  for (const url of ['/stories/f-one/', '/stories/e-one/', '/stories/f-carousel/']) {
    const { context, page } = await open(390, url, { js: false });
    await loadAll(page).catch(() => {});
    const hrefs = await page.locator('.article a:has(img)').evaluateAll((a) => a.map((x) => x.getAttribute('href')));
    const visible = await page.locator('.design-opener img').isVisible();
    check(`without JavaScript ${url} shows the design and links every photo`, visible && hrefs.length === 4 && new Set(hrefs).size === 4, `${visible} ${hrefs.length}`);
    await context.close();
  }

  // ---- print ----
  for (const url of ['/stories/f-one/', '/stories/e-one/']) {
    const { context, page } = await open(800, url);
    await page.emulateMedia({ media: 'print' });
    await loadAll(page);
    const m = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth, shown: [...document.querySelectorAll('.article img')].filter((i) => i.getBoundingClientRect().height > 0).length, opener: document.querySelector('.design-opener').getBoundingClientRect(), vw: innerWidth, color: getComputedStyle(document.querySelector('.article .prose p')).color, cap: getComputedStyle(document.querySelector('.article .prose > p'), '::first-letter').color, capped: document.querySelector('.article').classList.contains('has-drop-cap'), listen: getComputedStyle(document.querySelector('.listen')).display }));
    check(`print ${url}: all photos on the page, inside the margins, black text, no controls`, m.over <= 0 && m.shown === 4 && m.opener.left >= -0.5 && m.opener.right <= m.vw + 0.5 && m.opener.width > 0 && m.color === 'rgb(0, 0, 0)' && (!m.capped || m.cap === 'rgb(0, 0, 0)') && m.listen === 'none', JSON.stringify(m));
    const pdf = await page.pdf({ format: 'letter' });
    check(`print ${url}: a PDF is produced`, pdf.length > 10000);
    await context.close();
  }

  // ---- drop cap: looks only ----
  {
    const stub = () => { window.__spoken = []; window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } }; Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: { speak: (u) => { window.__spoken.push(u.text); setTimeout(() => u.onend?.(), 5); }, cancel() {}, pause() {}, resume() {}, getVoices: () => [], addEventListener() {}, paused: false, speaking: false } }); };
    const read = async () => {
      const { context, page } = await open(390, '/stories/f-one/', {}, stub);
      await page.click('[data-listen-start]');
      await delay(800);
      const out = await page.evaluate(() => { const p = document.querySelector('.article .prose > p'); const cap = getComputedStyle(p, '::first-letter'); return { spoken: window.__spoken.join(' '), text: document.querySelector('#article-body').textContent, size: parseFloat(cap.fontSize), body: parseFloat(getComputedStyle(p).fontSize), float: cap.float }; });
      out.aria = await page.locator('#article-body').ariaSnapshot();
      await context.close();
      return out;
    };
    const on = await read();
    setDesign('f-one', 'feature', 0);
    await restart();
    const off = await read();
    check('the drop cap is drawn when chosen', on.size > on.body * 2.5 && on.float === 'left' && off.float === 'none', JSON.stringify([on.size, on.body, on.float, off.float]));
    check('criterion 8: Listen, the accessibility tree and the text are identical with and without the drop cap', on.spoken.includes('Members of a made-up congregation') && on.spoken === off.spoken && on.aria === off.aria && on.text === off.text);
    setDesign('f-one', 'feature', 1);
    const starts = { 'one-word paragraph': `Yes.\n\n${PARA}`, quote: '"Come and see," a made-up neighbor said, and a made-up crowd did exactly that on a sunny afternoon.', digit: '120 made-up boxes left the building before the afternoon was over, which pleased everyone very much.', heading: `## A heading first\n\n${PARA}`, list: `- One made-up item\n- Another\n\n${PARA}`, marker: `{{photo 2}}\n\n${PARA}`, link: `[A made-up link](https://example.invalid/) opens this story. ${PARA}` };
    for (const [name, body] of Object.entries(starts)) seedStory(`cap-${name.replace(/ /g, '-')}`, [BIG(0), BIG(1)], { body });
    for (const name of Object.keys(starts)) setDesign(`cap-${name.replace(/ /g, '-')}`, 'feature', 1);
    await restart();
    for (const name of Object.keys(starts)) check(`drop cap: none when the story starts with a ${name}`, articleClass((await get(`/stories/cap-${name.replace(/ /g, '-')}/`)).text) === 'article design-feature');
  }

  // ---- the editor in the browser ----
  {
    const id = await newDraft('Synthetic browser choice', [BIG(0), BIG(1)]);
    const { context, page, errors } = await open(1280, `/admin/drafts/${id}`, { admin: true });
    await page.click('#studio-tab-settings');
    await page.locator('details[data-group="design"] > summary').click();
    await page.locator('label.ed-design', { hasText: 'Photo essay' }).click();
    for (let i = 0; i < 150 && draftRow(id).story_design !== 'photoEssay'; i++) await delay(200);
    check('choosing a design in the editor autosaves it', draftRow(id).story_design === 'photoEssay', draftRow(id).story_design);
    const sizes = await page.locator('label.ed-design').evaluateAll((l) => l.map((x) => x.getBoundingClientRect().height));
    check('the choices are at least 44px tall', sizes.length === 4 && sizes.every((h) => h >= 44));
    await page.locator('label', { hasText: 'Event' }).filter({ has: page.locator('input[name="announcementKind"]') }).click();
    await page.click('#studio-tab-settings');
    check('the note follows the content type without a reload', /always use Standard/.test(await page.locator('#design-note').textContent()) && await page.locator('#design-note').isVisible());
    if (axe) {
      await page.addScriptTag({ content: axe });
      const found = await page.evaluate(async () => (await window.axe.run(document.querySelector('details[data-group="design"]'), { resultTypes: ['violations'] })).violations.map((v) => v.id));
      check('axe: the Story design group has no violations', found.length === 0, found.join());
    }
    check('no script errors in the editor', errors.length === 0, errors.join());
    await context.close();
    const nojs = await open(390, `/admin/drafts/${reasons[1][1]}`, { admin: true, js: false });
    check('without JavaScript the editor shows the choices and why the page is Standard', await nojs.page.locator('input[name="storyDesign"]').count() === 4 && /too small/.test(await nojs.page.locator('#design-note').textContent() ?? ''));
    await nojs.context.close();
  }

  // ---- the card-to-story photo ----
  {
    run("UPDATE stories SET published_at = published_at + 1000000, rev = rev + 1 WHERE slug IN ('f-one', 'e-one', 'std-one')");
    await restart();
    const probe = () => { addEventListener('pagereveal', (e) => { e.viewTransition?.ready.then(() => { sessionStorage.setItem('named', JSON.stringify([...document.querySelectorAll('*')].filter((el) => el.style.viewTransitionName === 'story-photo').map((el) => el.className))); }); }); };
    for (const slugName of ['f-one', 'e-one', 'std-one']) {
      // Whether the browser has the opening photo laid out when it reveals the page is a matter of timing (Standard pages
      // too), so up to four navigations may be needed; a design that could never carry the photo would fail all of them.
      let named = null, problems = [], found = true;
      for (let attempt = 0; attempt < 4 && !(named && (slugName.startsWith('std') || /design-opener-frame/.test(named))); attempt++) {
        const { context, page, errors } = await open(1280, '/news/', { motion: 'no-preference', height: 1100 }, probe); // tall, so the opening photo is on screen
        await loadAll(page);
        const card = page.locator(`a.card[href="/stories/${slugName}/"]`).first();
        found = (await card.count()) > 0;
        if (found) {
          await card.scrollIntoViewIfNeeded();
          await card.click();
          await page.waitForURL(`**/stories/${slugName}/`);
          await delay(700);
          named = await page.evaluate(() => sessionStorage.getItem('named'));
          problems = errors;
        }
        await context.close();
      }
      check(`page transition into ${slugName}: the card photo is carried to the opening photo`, found && problems.length === 0 && named !== null && (slugName.startsWith('std') || /design-opener-frame/.test(named)), `${found} ${named} ${problems}`);
    }
  }

  {
    // A short window leaves the opening photo below the fold: the page just cross-fades.
    const probe = () => { addEventListener('pagereveal', (e) => { e.viewTransition?.ready.then(() => sessionStorage.setItem('named', JSON.stringify([...document.querySelectorAll('*')].filter((el) => el.style.viewTransitionName === 'story-photo').length))); }); };
    const { context, page, errors } = await open(1280, '/news/', { motion: 'no-preference', height: 600 }, probe);
    await page.locator('a.card[href="/stories/f-one/"]').first().click();
    await page.waitForURL('**/stories/f-one/');
    await page.waitForFunction(() => sessionStorage.getItem('named') !== null, null, { timeout: 5000 }).catch(() => {});
    check('page transition into a photo below the fold is skipped cleanly', await page.evaluate(() => sessionStorage.getItem('named')) === '0' && errors.length === 0, await page.evaluate(() => sessionStorage.getItem('named')));
    await context.close();
  }

  // ---- screenshot helpers ----
  const shot = async (url, name, width, options = {}, act) => {
    const { context, page } = await open(width, url, options);
    await loadAll(page);
    const target = act ? await act(page) : null;
    if (target) await target.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`) });
    else await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`), fullPage: true });
    await context.close();
  };
  const designSettings = (withGroup) => async (page) => {
    if (await page.locator('#studio-tab-settings').isVisible()) await page.locator('#studio-tab-settings').click();
    else await page.locator('.studio-mobile-actions :is(button,a)', { hasText: /settings/i }).first().click().catch(() => {});
    if (!withGroup) return page.locator('#studio-panel-settings');
    const group = page.locator('details[data-group="design"]');
    if (!(await group.evaluate((d) => d.open))) await group.locator('> summary').click();
    return group;
  };

  // ================= rollback and forward again =================
  if (BASE_DIST) {
    const keep = storyRow(slug);
    check('before rolling back the story is a Feature', keep.story_design === 'feature' && keep.drop_cap === 1);
    await stop();
    await start(BASE_DIST);
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      const before = await newDraft('Summer camp kitchen gets a new roof', [BIG(0), BIG(1)]);
      for (const width of [390, 1280]) {
        for (const [name, url] of [['standard', '/stories/std-one/'], ['feature', '/stories/f-one/'], ['photo-essay', '/stories/e-one/'], ['fallback-page', `/stories/${draftRow(reasons[1][1]).slug}/`]]) await shot(url, `before-${name}`, width);
        await shot(`/admin/drafts/${before}`, 'before-settings', width, { admin: true }, designSettings(false));
      }
    }
    const old = await get(`/stories/${slug}/`);
    check('rollback: the previous release serves the story as Standard', old.status === 200 && articleClass(old.text) === 'article' && imgs(old.text).length === 4);
    await post('/api/admin/stories/edit', { slug }, admin);
    await save(draft, { title: 'Synthetic title saved by the previous release' });
    const out = await publish(draft);
    check('rollback: the previous release edits and publishes it without touching the design', /n=published/.test(out.location) && storyRow(slug).title.endsWith('previous release') && storyRow(slug).story_design === 'feature' && storyRow(slug).drop_cap === 1 && draftRow(draft).story_design === 'feature', out.location);
    await stop();
    await start();
    const again = await get(`/stories/${slug}/`);
    check('forward again: the Feature design is back', articleClass(again.text).startsWith('article design-feature') && again.text.includes('saved by the previous release'), articleClass(again.text));
  } else console.log('SKIPPED  rollback (set BASE_DIST)');

  // ================= screenshots =================
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await restart();
    // Open drafts (a published draft's fields are disabled).
    const choice = await newDraft('Summer camp kitchen gets a new roof', [BIG(0), BIG(1)], { storyDesign: 'feature', dropCap: '1' });
    const small = reasons[1][1];
    const tiny = await newDraft('Youth choir learns its first anthem', [SMALL], { storyDesign: 'feature' });
    for (const width of [390, 1280]) {
      await shot('/stories/std-one/', 'after-standard', width);
      await shot('/stories/f-one/', 'after-feature', width);
      await shot('/stories/e-one/', 'after-photo-essay', width);
      await shot(`/stories/${draftRow(small).slug}/`, 'after-fallback-page', width);
      await shot(`/admin/drafts/${choice}`, 'after-settings-choice', width, { admin: true }, designSettings(true));
      await shot(`/admin/drafts/${tiny}`, 'after-fallback-message', width, { admin: true }, designSettings(true));
    }
    for (const width of [768, 1024, 1600, 1920]) await shot('/stories/f-one/', 'after-feature', width);
    await shot('/stories/long-title/', 'after-feature-long-title', 1280);
    await shot('/stories/long-title/', 'after-feature-long-title', 390);
    console.log(`screenshots in ${SHOTS}`);
  }
} catch (err) {
  fails++;
  console.log('FAIL  the script stopped: ' + (err.stack ?? err.message));
  console.log(logs.join('').slice(-3000));
} finally {
  await browser?.close().catch(() => {});
  await stop();
  fs.rmSync(scratch, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
}
