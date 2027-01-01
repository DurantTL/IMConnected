#!/usr/bin/env node
// Issue #275: the email newsletter builder. The BUILT server on a throwaway DATA_DIR with synthetic data only.
// (1) The data rules and the email generator with hostile input, (2) the release before: its database upgraded, custom
// roles, and that release still starting and saving on it (OLD_ROOT=<its built checkout>), (3) who may do what, saves,
// conflicts, no JavaScript and pictures, (4) a browser: drag, keyboard, undo, looks, WebP copies, axe, narrow screens.
//   npm run build && node scripts/test-newsletters.mjs        # from the repo root; PORT (default 26100)
// SHOTS=<folder> saves screenshots. PLAYWRIGHT_ROOT, CHROMIUM_PATH, CHROMIUM_NO_SANDBOX=1, AXE_JS. ONLY=rules,old,server,browser
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { findPlaywright } from './test-browser.mjs';

// The app's modules import each other without ".ts"; let this program load the pure ones.
registerHooks({ resolve(spec, context, next) {
  try { return next(spec, context); } catch (err) { if (spec.startsWith('.') && !/\.\w+$/.test(spec)) return next(`${spec}.ts`, context); throw err; }
} });
const D = await import('../src/lib/newsletter-data.ts');
const E = await import('../src/lib/newsletter-email.ts');
const F = await import('../src/lib/newsletter-fields.ts');

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 26100);
const BASE = `http://localhost:${PORT}`;
const OLD_ROOT = process.env.OLD_ROOT ? path.resolve(process.env.OLD_ROOT) : '';
const SHOTS = process.env.SHOTS || '';
const ONLY = (process.env.ONLY || 'rules,old,server,browser').split(',');
let dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-newsletters-'));
const made = [dataDir];
let passes = 0, fails = 0, server, browser;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIGRATIONS = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));

const withDb = (fn, dir = dataDir) => { const d = openDatabase(dir); try { return fn(d); } finally { d.close(); } };
const q = (sql, ...a) => withDb((d) => d.prepare(sql).all(...a));
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => withDb((d) => d.prepare(sql).run(...a));
const sha = (b) => createHash('sha256').update(b).digest('hex');

async function start(dir = ROOT) {
  server = spawn(process.execPath, [path.join(dir, 'dist/server/entry.mjs')], {
    cwd: dir,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, STORY_SYNC_TEST: '1', AUTH_SECRET: 'synthetic-newsletters-' + 's'.repeat(40), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', NO_PROXY: 'localhost,127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { const r = await fetch(BASE + '/admin/login'); await r.text(); if (r.status === 200) return; } catch { /* starting */ } await sleep(100); }
  throw new Error('the server did not start: ' + logs.join('').slice(-2000));
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const gone = new Promise((r) => server.once('exit', r));
  server.kill();
  await gone;
}
process.on('uncaughtException', (e) => { console.log(logs.join('').slice(-3000)); console.log(e.stack); server?.kill(); process.exit(1); });

const PEOPLE = {};
function person(d, name, { admin = false, access = 'contributor', role = '', groups = [] } = {}) {
  const now = Date.now();
  const id = Number(d.prepare("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)").run(`nl-${name}@synthetic.invalid`, `Synthetic ${name}`, admin ? 'admin' : 'editor', access, now, now, now).lastInsertRowid);
  if (role) d.prepare('UPDATE users SET role_id = ?, role_stamp = COALESCE(role_stamp, 0) + 1 WHERE id = ?').run(role, id);
  for (const g of groups) d.prepare('INSERT INTO user_groups (user_id, group_key) VALUES (?, ?)').run(id, g);
  const t = randomBytes(32).toString('base64url');
  d.prepare('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)').run(sha(t), id, now, now, now + 6 * 86400000, now);
  PEOPLE[name] = { id, cookie: `__Host-imc_session=${t}` };
}
async function req(who, method, url, fields, headers = {}) {
  const h = { ...headers };
  if (who) h.Cookie = PEOPLE[who].cookie;
  if (method !== 'GET') h.Origin = BASE;
  let body;
  if (fields instanceof FormData) body = fields;
  else if (fields) { body = new URLSearchParams(fields); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, loc: res.headers.get('location') ?? '', headers: res.headers, bytes, text: bytes.toString('utf8') };
}
const get = (url, who = null) => req(who, 'GET', url);
const feature = (...on) => run('INSERT INTO feature_settings (id, version, config, updated_at) VALUES (1, 1, ?1, 1) ON CONFLICT (id) DO UPDATE SET config = ?1, version = version + 1', JSON.stringify({ on }));

/** A small made-up picture: a gradient PNG, optionally carrying a text chunk that must not survive. */
function png(w = 640, h = 480, secret = '', hue = 0, level = -1) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * (w * 3 + 1) + 1 + x * 3;
    const sky = y < h * 0.55;
    raw[i] = (sky ? 40 + (x * 120) / w : 30 + hue) & 255; raw[i + 1] = sky ? 110 + (y * 90) / h : 90 + (x * 60) / w; raw[i + 2] = sky ? 190 : 40;
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0); out.write(type, 4); data.copy(out, 8);
    out.writeUInt32BE(zlib.crc32(out.subarray(4, data.length + 8)) >>> 0, data.length + 8);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), ...(secret ? [chunk('tEXt', Buffer.from(`Location\0${secret}`))] : []), chunk('IDAT', zlib.deflateSync(raw, { level })), chunk('IEND', Buffer.alloc(0))]);
}
const WEBP = Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=', 'base64');

/** A live story with one photo file, written straight into the database. */
function story(slug, title, { dek = 'A made-up summary of the made-up day.', group = '', date = '2026-10-01', photo = png(1600, 1000, '', slug.length), ext = 'png', announcement = null, alt = 'A made-up photo', more = [], language = '' } = {}) {
  const now = Date.now();
  run("INSERT INTO stories (slug, title, dek, section, area, author, church, date, body, featured, draft, status, source, published_at, updated_at, group_key, announcement) VALUES (?, ?, ?, 'news', 'churches', 'Synthetic Author', 'Synthetic Church', ?, 'Made up.', 0, 0, 'live', 'editor', ?, ?, ?, ?)", slug, title, dek, date, now, now, group, announcement);
  const id = one('SELECT id FROM stories WHERE slug = ?', slug).id;
  if (language) run('UPDATE stories SET language = ?, rev = rev + 1 WHERE id = ?', language, id);
  for (const [n, [photo_, alt_]] of (photo ? [[photo, alt], ...more] : []).entries()) {
    const hash = sha(photo_), rel = `stories/${slug}/${hash}.${ext}`;
    fs.mkdirSync(path.join(dataDir, 'media', 'stories', slug), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'media', rel), photo_);
    run('INSERT INTO story_photos (story_id, position, kind, path, alt, sha256, bytes) VALUES (?, ?, ?, ?, ?, ?, ?)', id, n, n ? 'gallery' : 'lead', rel, alt_, hash, photo_.length);
  }
}
const unpublish = (slug) => run("UPDATE stories SET status = 'unpublished', rev = rev + 1 WHERE slug = ?", slug);

// ---------- reading an edition as the builder's own form does ----------
const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const row = (id) => one('SELECT * FROM newsletter_editions WHERE id = ?', id);
const blocksOf = (id) => JSON.parse(row(id).data).blocks;
/** The builder page's form as a browser without JavaScript would send it. */
function formOf(html) {
  const form = /<form[^>]*id="nl-form"[\s\S]*?<\/form>/.exec(html)?.[0] ?? '';
  const out = new FormData();
  for (const m of form.matchAll(/<input\b([^>]*)>|<textarea\b([^>]*)>([\s\S]*?)<\/textarea>|<select\b([^>]*)>([\s\S]*?)<\/select>/g)) {
    const attrs = m[1] ?? m[2] ?? m[4];
    const name = /\bname="([^"]*)"/.exec(attrs)?.[1];
    if (!name) continue;
    if (m[2] !== undefined) out.append(name, unescape(m[3]));
    else if (m[4] !== undefined) {
      const options = [...m[5].matchAll(/<option\b([^>]*)>/g)].map((o) => o[1]);
      const chosen = options.find((o) => /\sselected/.test(o)) ?? options[0] ?? '';
      out.append(name, unescape(/value="([^"]*)"/.exec(chosen)?.[1] ?? ''));
    } else {
      const type = /\btype="([^"]*)"/.exec(attrs)?.[1] ?? 'text';
      if (type === 'file') continue;
      if ((type === 'checkbox' || type === 'radio') && !/\schecked/.test(attrs)) continue;
      out.append(name, unescape(/\bvalue="([^"]*)"/.exec(attrs)?.[1] ?? (type === 'checkbox' ? 'on' : '')));
    }
  }
  return out;
}
async function post(who, id, action, changes = {}, { from } = {}) {
  const form = from ?? formOf((await get(`/admin/newsletters/${id}`, who)).text);
  form.set('do', action);
  for (const [k, v] of Object.entries(changes)) form.set(k, v);
  return req(who, 'POST', `/admin/newsletters/${id}`, form);
}
async function create(who, name = 'Synthetic edition', group = '') {
  const r = await req(who, 'POST', '/admin/newsletters', { name, group, page_user: String(PEOPLE[who].id) });
  return { ...r, id: Number(/\/admin\/newsletters\/(\d+)/.exec(r.loc)?.[1] ?? 0) };
}

/** What must be true of any email the generator writes. */
function validEmail(name, html) {
  const tags = [...html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)(table|tr|td|div|a|p|h1|h2|h3|body|html|head|span|strong|em)\b[^>]*?(\/?)>/g)];
  const stack = [];
  let balanced = true;
  for (const [, close, tag, self] of tags) { if (self) continue; if (!close) stack.push(tag); else if (stack.pop() !== tag) { balanced = false; break; } }
  check(`${name}: tags are balanced`, balanced && stack.length === 0, stack.join());
  check(`${name}: no script, form, frame, stylesheet link or external font`, !/<(script|form|iframe|object|embed|link|video|svg|input|button)\b|@import|@font-face|url\(/i.test(html));
  const styles = [...html.matchAll(/\sstyle="([^"]*)"/g)].map((m) => m[1]).join(';') + [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join(';');
  check(`${name}: no position, flex or grid`, !/(?<![-\w])position\s*:|display\s*:\s*(flex|grid|inline-flex)|grid-template|flex-direction/i.test(styles));
  check(`${name}: no event handler or javascript address`, !/<[^>]*\son\w+\s*=/i.test(html.replace(/="[^"]*"/g, '=""')) && !/(href|src)="\s*(javascript|data|vbscript):/i.test(html));
  const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
  check(`${name}: every picture is absolute, with alt and width`, imgs.every((i) => /src="https?:\/\//.test(i) && /\salt="/.test(i) && /\swidth="\d+"/.test(i)), imgs.find((i) => !/src="https?:\/\//.test(i) || !/\salt="/.test(i)) ?? '');
  const links = [...html.matchAll(/<a\b[^>]*\shref="([^"]*)"/g)].map((m) => m[1]);
  check(`${name}: every link is absolute or the unsubscribe marker`, links.every((l) => /^(https?:\/\/|mailto:)/.test(l) || l === E.UNSUBSCRIBE_MARKER), links.find((l) => !/^(https?:\/\/|mailto:)/.test(l) && l !== E.UNSUBSCRIBE_MARKER) ?? '');
  check(`${name}: layout tables are presentation`, [...html.matchAll(/<table\b[^>]*>/g)].every((m) => m[0].includes('role="presentation"')));
  check(`${name}: has a language, a preheader and both service markers`, /<html[^>]*\slang="/.test(html) && html.includes(E.UNSUBSCRIBE_MARKER) && html.includes(E.POSTAL_MARKER) && /display:none/.test(html));
}

const HOSTILE = `"><script>alert(1)</script><img src=x onerror=alert(2)> {{unsubscribe_url}} </td></table> <!--[if mso]> & 'x'`;
function hostileData() {
  const block = (type, id, extra = {}) => ({ ...D.newBlock(type, id), ...extra });
  const pic = { full: 'a'.repeat(64) + '.png', file: 'a'.repeat(64) + '.png', w: 600, h: 400, from: 'upload', alt: HOSTILE, raw: false };
  return { settings: { ...D.DEFAULT_SETTINGS, button: HOSTILE.slice(0, 60) }, blocks: [
    block('story', 1, { slug: 'synthetic-one', title: HOSTILE.slice(0, D.LIMITS.title), summary: HOSTILE, label: HOSTILE.slice(0, 60), alt: HOSTILE, pic }),
    block('text', 2, { text: `${HOSTILE}\n\n[x](javascript:alert(3)) [y](https://example.invalid/"><b>) **<b>bold</b>**` }),
    block('heading', 3, { text: HOSTILE.slice(0, 120) }),
    block('button', 4, { label: HOSTILE.slice(0, 60), url: 'javascript:alert(4)' }),
    block('quote', 5, { text: HOSTILE, who: HOSTILE.slice(0, 80) }),
    block('video', 6, { url: 'https://evil.invalid/"onload="x', label: HOSTILE.slice(0, 60), alt: HOSTILE, pic }),
    block('sponsor', 7, { url: 'data:text/html,x', label: HOSTILE.slice(0, 60), alt: HOSTILE, pic }),
    block('social', 8, { links: [{ label: HOSTILE.slice(0, 60), url: 'vbscript:x' }, { label: 'Fine', url: 'https://example.invalid/?a="<' }] }),
    block('picture', 9, { alt: HOSTILE, url: '//evil.invalid', pic }),
    block('divider', 10),
  ] };
}
const context = (over = {}) => ({ site: 'https://news.example.invalid', pictures: 'https://news.example.invalid/media/newsletters/', orgName: HOSTILE, publisher: HOSTILE, email: 'team@example.invalid', month: 'October 2026', group: HOSTILE,
  stories: { 'synthetic-one': { slug: 'synthetic-one', title: HOSTILE, summary: HOSTILE, url: 'https://news.example.invalid/stories/synthetic-one/', group: '', groupName: '', eventDate: '2026-11-01', date: '2026-10-01', photos: [{ from: 'story:synthetic-one:0', src: '/media/x.png', label: HOSTILE, alt: HOSTILE }] } }, ...over });

// ================= 1. the rules and the generator =================
function rules() {
  section('the rules and the generator');
  const data = hostileData();
  const doc = { subject: HOSTILE, preview: HOSTILE, data };
  const html = E.emailHtml(doc, context());
  validEmail('hostile', html);
  // What a person typed may show as words, never as markup.
  check('hostile text is never markup', !/<script|<img src=x|<b>|<\/td><\/table> <!--\[if mso\]>/i.test(html) && !/onerror=alert\(2\)>/.test(html.replace(/&lt;[^<]*?&gt;/g, '')));
  check('a typed service marker does not become one', html.split(E.UNSUBSCRIBE_MARKER).length === 2 && html.split(E.POSTAL_MARKER).length === 2, `${html.split(E.UNSUBSCRIBE_MARKER).length}`);
  check('bad links are dropped', !/javascript:|data:text|vbscript:|evil\.invalid|href="\/\//i.test(html.replace(/&lt;[\s\S]*?&gt;/g, '').match(/(href|src)="[^"]*"/g)?.join(' ') ?? ''));
  const txt = E.emailText(doc, context());
  check('the plain text has the markers once and no bad link', txt.split(E.UNSUBSCRIBE_MARKER).length === 2 && txt.includes(E.POSTAL_MARKER));
  check('the checklist says what is wrong', (() => { const list = E.checklist({ ...doc, subject: '', data: { ...data, blocks: data.blocks.map((b) => ({ ...b, alt: '', ...(b.pic ? { pic: { ...b.pic, alt: '' } } : {}) })) } }, context({ stories: {} })).map((c) => c.text).join(' | ').toLowerCase(); return list.includes('subject') && list.includes('describe') && list.includes('no longer') && list.includes('link'); })());
  check('over 100 KB is warned', E.checklist(doc, context(), 101 * 1024).some((c) => /102|100|clip|cut/i.test(c.text)));

  const links = ['https://example.invalid/a', 'http://example.invalid', 'mailto:a@example.invalid?subject=Hi'];
  const bad = ['javascript:alert(1)', 'JAVASCRIPT:x', 'data:text/html,x', '//example.invalid', '/stories/a/', 'ftp://example.invalid', 'https://user:pw@example.invalid', 'https://exa mple.invalid', 'https://example.invalid/{x}', 'https://example.invalid/"', 'mailto:nobody', ' ', 'https://', 'https://' + 'a'.repeat(3000)];
  check('the link checker takes web and mail addresses only', links.every((l) => D.safeLink(l)) && bad.every((l) => !D.safeLink(l)), bad.filter((l) => D.safeLink(l)).join());
  check('a video link is YouTube, Vimeo or this site', !!D.videoLink('https://youtu.be/abc', 'https://s.example.invalid') && !!D.videoLink('https://s.example.invalid/stories/a/', 'https://s.example.invalid') && !D.videoLink('https://evil.invalid/v', 'https://s.example.invalid'));

  const good = { v: 1, settings: D.DEFAULT_SETTINGS, blocks: [D.newBlock('text', 1)] };
  check('a plain edition passes the strict check', D.checkData(good).ok);
  const refused = (name, mutate) => { const d = JSON.parse(JSON.stringify(good)); mutate(d); check(`refused: ${name}`, !D.checkData(d).ok); };
  refused('an unknown block type', (d) => { d.blocks[0].type = 'iframe'; });
  refused('a type named like a prototype member', (d) => { d.blocks[0].type = 'constructor'; });
  refused('too many blocks', (d) => { d.blocks = Array.from({ length: 41 }, (_, i) => D.newBlock('divider', i + 1)); });
  refused('two blocks with one id', (d) => { d.blocks.push(D.newBlock('divider', 1)); });
  refused('words over the limit', (d) => { d.blocks[0].text = 'x'.repeat(D.LIMITS.text + 1); });
  refused('a color that is not a color', (d) => { d.blocks[0].color = 'red;} body{display:none'; });
  refused('a background that is a url', (d) => { d.blocks[0].bg = 'url(x)'; });
  refused('a size out of range', (d) => { d.blocks[0].size = 9999; });
  refused('space that is not a number', (d) => { d.blocks[0].space = '12px'; });
  refused('a picture file with a path', (d) => { d.blocks[0] = { ...D.newBlock('picture', 1), pic: { full: '../x.png', file: '../x.png', w: 1, h: 1, from: '' } }; });
  refused('a style that is not offered', (d) => { d.settings.style = 'x" onload="'; });
  check('more than 200 KB is refused', !D.checkData({ ...good, blocks: Array.from({ length: 40 }, (_, i) => ({ ...D.newBlock('text', i + 1), text: 'é'.repeat(D.LIMITS.text) })) }).ok);
  const newer = D.readData(JSON.stringify({ ...good, blocks: [{ ...D.newBlock('text', 1), type: 'hologram' }] }));
  check('a newer kind of block reads as made by a newer version', newer.newer === true);
  check('an unreadable row does not throw', D.readData('not json').newer === true && D.readData('null').blocks.length === 0);
  check('a picture from Studio is a kind of block', D.OFFERED.includes('design') && D.TYPES.includes('design'));

  const plain = { settings: D.DEFAULT_SETTINGS, blocks: [1, 2, 3].map((i) => D.newBlock('heading', i)) };
  const order = (d) => d.blocks.map((b) => b.id).join();
  check('blocks move, copy and go', order(D.applyOp(plain, 'down:1')) === '2,1,3' && order(D.applyOp(plain, 'up:3')) === '1,3,2' && order(D.applyOp(plain, 'move:1:2')) === '2,3,1' && D.applyOp(plain, 'copy:1').blocks.length === 4 && order(D.applyOp(plain, 'remove:2')) === '1,3');
  check('every look can be worn and passes', D.LOOKS.every((l) => D.checkData({ v: 1, ...D.wearLook(hostileData(), l.key) }).ok || D.checkData(JSON.parse(D.serializeData(D.wearLook(plain, l.key)))).ok));
  for (const look of D.LOOKS) validEmail(`look ${look.key}`, E.emailHtml(doc, context()).length ? E.emailHtml({ ...doc, data: D.wearLook(data, look.key) }, context()) : '');
  const fields = F.blocksHtml(data, { pictures: '/api/admin/newsletters/picture/', stories: context().stories, choices: [{ from: 'library:x', src: '/x', label: HOSTILE }], designs: [{ from: 'design:1', src: '/x', label: HOSTILE }] });
  check('the block cards escape what was typed', !/<script|<img src=x|onerror=alert\(2\)>/i.test(fields.replace(/&lt;[\s\S]*?&gt;/g, '')));
  check('a hard-to-read pair is pointed out', E.hardToRead({ subject: '', preview: '', data: { settings: D.DEFAULT_SETTINGS, blocks: [{ ...D.newBlock('text', 1), text: 'x', color: '#dddddd' }], next: 2 } }, context()).length === 1);
  looksAndOutlook();
}

const SHA = 'a'.repeat(64) + '.png';
const PIC = { ...D.NO_PIC, full: SHA, file: SHA, w: 1200, h: 800, from: 'story:synthetic-one:0', alt: 'The words of this photo' };
/** One of each block, in ordinary made-up words. */
function sampleData(look) {
  const block = (type, id, extra = {}) => ({ ...D.newBlock(type, id), ...extra });
  return D.wearLook({ settings: { ...D.DEFAULT_SETTINGS }, next: 20, blocks: [
    block('story', 1, { slug: 'synthetic-one', pic: PIC }), block('heading', 2, { text: 'This week' }), block('story', 3, { slug: 'synthetic-one', pic: PIC }), block('story', 4, { slug: 'synthetic-one', pic: PIC }),
    block('text', 5, { text: 'Hello [there](https://example.invalid/a).' }), block('button', 6, { label: 'See the calendar', url: 'https://example.invalid/calendar' }), block('quote', 7, { text: 'We stayed for supper.', who: 'A made-up neighbor' }),
    block('video', 8, { url: 'https://youtu.be/abc', label: 'Watch', pic: PIC }), block('sponsor', 9, { label: 'Synthetic Bakery', url: 'https://example.invalid/b', pic: PIC }), block('social', 10, { links: [{ label: 'Facebook', url: 'https://facebook.com/madeup' }] }), block('divider', 11), block('picture', 12, { pic: PIC }),
  ] }, look);
}
const calmContext = (over = {}, story = {}) => ({ site: 'https://news.example.invalid', pictures: 'https://news.example.invalid/media/newsletters/', orgName: 'Synthetic News', publisher: 'Synthetic Publisher', email: 'team@example.invalid', month: 'December 2026', group: '', lang: 'en',
  stories: { 'synthetic-one': { slug: 'synthetic-one', title: 'Harvest supper', summary: 'A made-up supper.', url: 'https://news.example.invalid/stories/synthetic-one/', group: '', groupName: '', eventDate: '2026-11-01', photos: [], ...story } }, ...over });

function looksAndOutlook() {
  // B1: a block's number is never given again.
  const few = { settings: D.DEFAULT_SETTINGS, blocks: [1, 2].map((i) => D.newBlock('heading', i)), next: 3 };
  const less = D.applyOp(few, 'remove:2'), again = D.applyOp(less, 'add:text');
  check('a removed block’s number is not used again', again.blocks.at(-1).id === 3 && D.applyOp(less, 'copy:1').blocks.at(-1).id === 3, again.blocks.map((b) => b.id).join());
  const stored = D.checkData(JSON.parse(D.serializeData(less)));
  check('not after a save either', stored.ok && D.nextId(stored.data) === 3 && D.nextId(D.readData(D.serializeData(less))) === 3);
  // L1: what the form says a block is wins over what is stored.
  const form = new FormData();
  for (const [k, v] of Object.entries({ b: '2', b2_type: 'text', b2_text: 'Mine' })) form.set(k, v);
  const swapped = D.dataFromForm(form, { ...few, blocks: [{ ...D.newBlock('picture', 2), pic: PIC }] }).blocks.find((b) => b.id === 2);
  check('a form’s own block type is used, without the other block’s picture', swapped?.type === 'text' && swapped.text === 'Mine' && !swapped.pic?.file, JSON.stringify(swapped));

  // M5
  const one = (b, ctx = calmContext()) => ({ subject: 'x', preview: '', data: { settings: D.DEFAULT_SETTINGS, blocks: [b], next: 9 } });
  const alts = (html) => [...html.matchAll(/<img\b[^>]*\salt="([^"]*)"/g)].map((m) => m[1]);
  const second = { ...D.newBlock('story', 1), slug: 'synthetic-one', pic: { ...PIC, from: 'story:synthetic-one:1', alt: 'The second photo' } };
  check('a picture is described by its own words', alts(E.emailHtml(one(second), calmContext())).includes('The second photo'));
  check('words typed for it win', alts(E.emailHtml(one({ ...second, alt: 'Typed' }), calmContext())).includes('Typed'));
  check('an upload without words is pointed out', E.checklist(one({ ...D.newBlock('picture', 1), pic: { ...PIC, from: 'upload', alt: '' } }), calmContext()).some((c) => c.kind === 'alt') && !E.checklist(one(second), calmContext()).some((c) => c.kind === 'alt'));
  check('a full-size picture is pointed out', E.checklist(one({ ...second, pic: { ...second.pic, raw: true } }), calmContext()).some((c) => c.kind === 'picture' && /full-size/.test(c.text)));

  // M6: Outlook for Windows takes the width attribute as it is, so none may be wider than the cell around it.
  for (const look of D.LOOKS) for (const bg of ['', '#f7f3ea']) {
    const data = sampleData(look.key);
    const html = E.emailHtml({ subject: 'x', preview: '', data: { ...data, blocks: data.blocks.map((b) => ({ ...b, bg })) } }, calmContext());
    const wide = tooWide(html);
    check(`look ${look.key}${bg && ' with a background'}: no picture is wider than its box`, wide.length === 0, wide.join());
  }

  // M7
  const TAGS = ['*|UNSUB|*', '[[firstname]]', '%%email%%', '{{ contact.x }}', '{% if x %}', '{$name}', '%recipient.name%', '%UNSUBSCRIBELINK%', '*|IF:X|*'];
  const LIVE = /\*\|[^|]*\|\*|\[\[[^\]]*\]\]|%%[^%]*%%|\{\{(?!UNSUB|POSTAL)|\{%|\{\$|%[A-Za-z][\w.-]*%/;
  check('every service’s merge tag is broken up and still reads', TAGS.every((t) => !LIVE.test(D.noMergeTags(t)) && D.noMergeTags(t).replace(/ /g, '') === t.replace(/ /g, '')), TAGS.map(D.noMergeTags).join(' ; '));
  check('ordinary words are left as they are', ['50% off, 20% more', 'A * star | bar', '[one] {two}', 'https://example.invalid/caf%C3%A9'].every((t) => D.noMergeTags(t) === t), D.noMergeTags('50% off, 20% more'));
  const words = TAGS.join(' ');
  const tagged = sampleData('classic');
  tagged.settings.button = '*|B|*';
  tagged.blocks = tagged.blocks.map((b) => ({ ...b, title: '', ...(b.type === 'text' ? { text: `${words} [a](https://example.invalid/?a=*|X|*) [b](https://example.invalid/[[x]]/%%y%%)` } : b.type === 'heading' ? { text: words } : b.type === 'quote' ? { text: words, who: words } : b.label ? { label: '*|L|*' } : {}), alt: words }));
  const tagCtx = calmContext({ orgName: '*|ORG|*', publisher: '%%p%%', group: '[[g]]', month: '*|M|*' }, { title: words, summary: words });
  const tagDoc = { subject: words, preview: words, data: tagged };
  for (const [name, out] of [['HTML', E.emailHtml(tagDoc, tagCtx)], ['plain text', E.emailText(tagDoc, tagCtx)]]) {
    const rest = out.replaceAll(E.UNSUBSCRIBE_MARKER, '').replaceAll(E.POSTAL_MARKER, '');
    check(`no typed merge tag is live in the ${name}`, !LIVE.test(rest) && rest.includes('UNSUB'), LIVE.exec(rest)?.[0]);
  }

  const doc = (look, over = {}) => ({ subject: 'x', preview: 'y', data: { ...sampleData(look), ...over } });
  for (const { key } of D.LOOKS) {
    const html = E.emailHtml(doc(key), calmContext());
    validEmail(`look ${key} in plain words`, html);
    // L4: the padding belongs to the link itself, so all of the button can be tapped.
    const button = /<a\b[^>]*>(?:(?!<\/a>)[\s\S])*See the calendar/.exec(html)?.[0].match(/<a\b[^>]*>/g)?.at(-1) ?? '';
    check(`look ${key}: all of the button is the link`, /display:(inline-)?block/.test(button) && /padding:\s*1\dpx/.test(button), button);
    // L7: mail servers may break longer lines in the middle of a tag.
    const long = Math.max(...html.split('\n').map((l) => Buffer.byteLength(l)));
    check(`look ${key}: no line over 998 bytes`, long <= 998, String(long));
    check(`look ${key}: nothing to put right in its own colors`, E.hardToRead(doc(key), calmContext()).length === 0, JSON.stringify(E.hardToRead(doc(key), calmContext())));
    const sizes = [...html.matchAll(/<p\b[^>]*font-size:(\d+)px/g)].map((m) => Number(m[1]));
    check(`look ${key}: story words are 16px or larger`, new RegExp(`font-size:(1[6-9]|2\\d)px[^>]*>A made-up supper`).test(html), sizes.join());
    check(`look ${key}: a photo beside words fills a phone`, !/<img[^>]*class="[^"]*"/.test(html) || /img[^{]*\{[^}]*max-width:100%\s*!important/.test(html));
    const own = D.wearLook({ ...sampleData(key), settings: { ...D.DEFAULT_SETTINGS, color: '#7a1f5c', accent: '#ffe680', own: true } }, key).settings;
    check(`look ${key}: keeps the organization’s own colors`, own.color === '#7a1f5c' && own.accent === '#ffe680');
  }
  const longText = E.emailHtml({ subject: 'x', preview: '', data: { settings: D.DEFAULT_SETTINGS, blocks: [{ ...D.newBlock('text', 1), text: 'word '.repeat(700).trim() }], next: 2 } }, calmContext());
  check('a long paragraph is broken into lines too', longText.split('\n').every((l) => Buffer.byteLength(l) <= 998));
  const palettes = D.LOOKS.map((l) => [l.page, l.paper, l.settings.color, l.settings.accent].join()), layouts = D.LOOKS.map((l) => l.settings.style), letters = D.LOOKS.map((l) => l.settings.font);
  check('the seven looks share no palette, layout or lettering', [palettes, layouts, letters].every((x) => new Set(x).size === 7), `${layouts} ${letters}`);
  const samples = E.lookSamples(D.DEFAULT_SETTINGS, HOSTILE);
  check('every look has its own sample, with no link and nothing hostile', new Set(Object.values(samples)).size === 7 && Object.values(samples).every((h) => !/<a\b|<script|onerror=alert\(2\)>/.test(h.replace(/&lt;[\s\S]*?&gt;/g, ''))));

  // L6
  const colors = (color, look = 'classic') => { const d = sampleData(look); d.settings = { ...d.settings, color, accent: color, own: true }; return E.hardToRead({ subject: '', preview: '', data: d }, calmContext()); };
  for (const look of D.LOOKS) for (const c of ['#ffe680', '#13294b', '#777777']) check(`look ${look.key} stays readable with ${c}`, colors(c, look.key).length === 0, JSON.stringify(colors(c, look.key)));
  const navy = { ...D.newBlock('heading', 1), text: 'Navy on navy', color: '#13294b', bg: '#13294b' };
  check('words in the color of their own band are pointed out', E.hardToRead(one(navy), calmContext()).length === 1);

  {
    const lines = [1, 3, 7].flatMap((n) => Array.from({ length: 30 }, (_, i) => E.emailHtml(one({ ...D.newBlock('quote', 1), text: `${'a'.repeat(i)}${`/${'b'.repeat(n)}`.repeat(Math.floor(590 / (n + 1)))}` }), calmContext()))).flatMap((html) => html.split('\n'));
    check('a long line is never cut inside a tag', !lines.some((l) => /<(w|wb|wbr)?$/.test(l)), lines.find((l) => /<(w|wb|wbr)?$/.test(l))?.slice(-40));
  }
  // L8
  const spanish = E.emailHtml(doc('classic'), calmContext({ lang: 'en' }, { lang: 'es', title: 'Cena de cosecha' }));
  check('the email is in the site’s language', /<html[^>]*\slang="es"/.test(E.emailHtml(doc('classic'), calmContext({ lang: 'es' }))) && /<html[^>]*\slang="en"/.test(spanish));
  check('a story in another language says so', /lang="es"[^>]*>(?:(?!lang="en")[\s\S])*Cena de cosecha/.test(spanish));
  const tray = F.trayHtml([{ slug: 'x', title: HOSTILE, groupName: '', date: '2026-10-01', lang: 'es', language: 'Spanish', photos: [] }], new Set());
  check('the story list shows its language, escaped', tray.includes('Spanish') && tray.includes('lang="es"') && !/<script|<img src=x/.test(tray));
}

/** Pictures whose width attribute is larger than the room their nearest cell with a width leaves (its padding taken off). */
function tooWide(html) {
  const out = [], stack = [];
  for (const m of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)(table|td|img)\b([^>]*)>/g)) {
    const [, close, tag, attrs] = m;
    if (close) { while (stack.length && stack.pop().tag !== tag); continue; }
    const width = Number(/\swidth="(\d+)"/.exec(attrs)?.[1] ?? 0), room = stack.at(-1)?.room ?? 600;
    if (tag === 'img') { if (width > room) out.push(`${width} in ${room}`); continue; }
    const px = (v) => Number(/^(\d+)px$/.exec(v ?? '')?.[1] ?? 0);
    const pad = /padding:([^;"]+)/.exec(attrs)?.[1].trim().split(/\s+/) ?? [];
    const right = px(pad[1] ?? pad[0]), left = px(pad[3] ?? pad[1] ?? pad[0]);
    const sides = [...attrs.matchAll(/border(-left|-right)?:(\d+)px/g)].reduce((n, b) => n + Number(b[2]) * (b[1] ? 1 : 2), 0);
    stack.push({ tag, room: Math.min(width || room, room) - (tag === 'td' ? left + right : 0) - sides });
  }
  return out;
}

// ================= 2. the release before =================
async function oldRelease() {
  section('the release before');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-newsletters-roles-'));
  made.push(dir);
  const d = openDatabase(dir);
  runMigrations(d, MIGRATIONS.filter((m) => m.name < '084'));
  const at = Date.now();
  const custom = (id, copy) => {
    d.prepare('INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES (?, ?, 0, 1, ?, ?)').run(id, id, at, at);
    d.prepare('INSERT INTO role_permissions (role_id, permission, scope) SELECT ?, permission, scope FROM role_permissions WHERE role_id = ?').run(id, copy);
    d.prepare("INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES (?, 'people.manage', 'all')").run(id);
  };
  custom('lead-editor', 'editor');
  custom('lead-communicator', 'communicator');
  d.prepare("INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES ('small', 'small', 0, 1, ?, ?)").run(at, at);
  d.prepare("INSERT INTO role_permissions (role_id, permission, scope) VALUES ('small', 'people.manage', 'all')").run();
  runMigrations(d, MIGRATIONS);
  const scope = (role) => d.prepare("SELECT scope FROM role_permissions WHERE role_id = ? AND permission = 'newsletter.edit'").get(role)?.scope ?? '';
  check('the built-in roles are seeded', scope('admin') === 'all' && scope('editor') === 'all' && scope('communicator') === 'group' && !scope('contributor') && !scope('section'));
  check('custom roles that could give them get what they need', scope('lead-editor') === 'all' && scope('lead-communicator') === 'group', `${scope('lead-editor')} ${scope('lead-communicator')}`);
  check('other custom roles get nothing', scope('small') === '');
  d.close();

  if (!OLD_ROOT) { console.log('SKIP  the release before (set OLD_ROOT to its built checkout)'); return; }
  const keep = dataDir;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-newsletters-old-'));
  made.push(dataDir);
  try {
    await start(OLD_ROOT);
    withDb((db) => { person(db, 'oldadmin', { admin: true, access: 'full' }); });
    story('synthetic-old', 'Made in the release before');
    await stop();
    await start();
    feature('newsletters');
    await sleep(1200);
    check('the old database is upgraded', !!one("SELECT 1 FROM schema_migrations WHERE name = '084_newsletters.sql'"));
    const e = await create('oldadmin');
    const added = await post('oldadmin', e.id, 'add-story:synthetic-old');
    check('an edition is made with a story from before', added.status === 303 && blocksOf(e.id).length === 1, `${added.status}`);
    await stop();
    await start(OLD_ROOT);
    check('the release before still starts on the upgraded database', (await get('/admin', 'oldadmin')).status === 200 && (await get('/stories/synthetic-old/')).status === 200);
    const saved = await req('oldadmin', 'POST', '/api/admin/drafts/new', {});
    check('and still writes to it', saved.status === 303, `${saved.status}`);
    check('it has no newsletter builder', (await get('/admin/newsletters', 'oldadmin')).status === 404);
    check('the edition is still there', one('SELECT COUNT(*) AS n FROM newsletter_editions').n === 1);
    await stop();
  } finally {
    await stop();
    dataDir = keep;
  }
}

// ================= 3. the server =================
const PUBLIC = ['/', '/stories/synthetic-one/', '/news/', '/issues/', '/stories.json', '/rss.xml'];
const publicPages = async () => { const out = []; for (const u of PUBLIC) out.push((await get(u)).text.replace(/("generated":\s*)"[^"]*"/g, '$1""')); return out; };

async function serverChecks() {
  section('the server');
  await start();
  withDb((d) => {
    d.prepare("INSERT INTO site_groups (key, name, position) VALUES ('north', 'Synthetic North', 1), ('south', 'Synthetic South', 2)").run();
    person(d, 'admin', { admin: true, access: 'full' });
    person(d, 'editor', { access: 'full' });
    person(d, 'north', { role: 'communicator', groups: ['north'] });
    person(d, 'south', { role: 'communicator', groups: ['south'] });
    person(d, 'news', { access: 'section' });
    person(d, 'writer');
    d.prepare("INSERT INTO user_sections (user_id, section) VALUES (?, 'news')").run(PEOPLE.news.id);
  });
  story('synthetic-one', 'Harvest supper feeds the neighbors');
  story('synthetic-north', 'A made-up northern picnic', { group: 'north', date: '2026-01-01' });
  story('synthetic-webp', 'A made-up story with a WebP photo', { photo: WEBP, ext: 'webp' });
  for (let i = 0; i < 300 && !one("SELECT 1 FROM app_state WHERE key = 'git_adopted_at'"); i++) await sleep(100);
  check('the archive is in', !!one("SELECT 1 FROM app_state WHERE key = 'git_adopted_at'"));

  for (const url of ['/admin/newsletters', '/admin/newsletters/add?story=synthetic-one', '/admin/newsletters/1']) check(`off: ${url} is not there`, (await get(url, 'admin')).status === 404);
  check('off: no menu item and no copy button', !/newsletters/.test((await get('/admin/published', 'admin')).text.replace(/newsletter[ -]issue/gi, '')));
  feature('groups');
  await sleep(1200);
  const publicBefore = await publicPages();
  feature('newsletters', 'groups');
  await sleep(1200);
  check('public pages are unchanged with it on', JSON.stringify(await publicPages()) === JSON.stringify(publicBefore));
  const published = (await get('/admin/published', 'admin')).text;
  check('on: menu, row link and bulk button', published.includes('href="/admin/newsletters"') && published.includes('/admin/newsletters/add?story=synthetic-one') && published.includes('formaction="/admin/newsletters/add"'));
  check('on: the content list offers it', (await get('/admin/content', 'admin')).text.includes('/admin/newsletters/add?story=synthetic-one'));
  check('signed out is sent to sign in', [302, 303].includes((await get('/admin/newsletters')).status));
  for (const who of ['writer', 'news']) check(`${who}: refused`, (await get('/admin/newsletters', who)).status === 403 && !(await get('/admin/published', who)).text.includes('Copy to newsletter'));

  // Making, adding, ordering and saving with ordinary forms.
  const drafts = JSON.stringify([q('SELECT * FROM drafts'), q('SELECT * FROM stories')]);
  const e = await create('editor');
  check('an editor makes an edition', e.status === 303 && e.id > 0, `${e.status} ${e.text.slice(0, 300)}`);
  let r = await post('editor', e.id, 'add-story:synthetic-one');
  check('no JS: a story is added, with its picture copied', r.status === 303 && blocksOf(e.id)[0]?.slug === 'synthetic-one', `${r.status} ${r.text.slice(0, 300)}`);
  const storyPic = blocksOf(e.id)[0]?.pic ?? {};
  check('the copy is named by its content', /^[0-9a-f]{64}\.png$/.test(storyPic.file ?? ''), JSON.stringify(storyPic));
  for (const type of D.OFFERED.filter((t) => t !== 'story')) await post('editor', e.id, `add:${type}`);
  check('no JS: every kind of block can be added', blocksOf(e.id).length === 1 + D.OFFERED.filter((t) => t !== 'story').length, blocksOf(e.id).map((b) => b.type).join());
  const idOf = (type) => blocksOf(e.id).find((b) => b.type === type).id;
  r = await post('editor', e.id, 'save', { [`b${idOf('text')}_text`]: 'Hello **neighbors**.\n\nA [link](https://example.invalid/a).', [`b${idOf('heading')}_text`]: 'This week', [`b${idOf('button')}_label`]: 'Give', [`b${idOf('button')}_url`]: 'https://example.invalid/give', subject: 'Synthetic subject', preview: 'Synthetic preview line', issue: '7', [`b1_title`]: 'Supper, said our way' });
  check('no JS: words, subject and issue number are saved', r.status === 303 && row(e.id).subject === 'Synthetic subject' && row(e.id).issue === 7 && blocksOf(e.id)[0].title === 'Supper, said our way' && blocksOf(e.id).find((b) => b.type === 'text').text.includes('**neighbors**'), `${r.status} ${r.text.slice(0, 300)}`);
  check('the story itself is not changed', JSON.stringify([q('SELECT * FROM drafts'), q('SELECT * FROM stories')]) === drafts);
  r = await post('editor', e.id, 'words:1');
  check('“Use the story’s words again” clears them', blocksOf(e.id)[0].title === '');
  const before = blocksOf(e.id).map((b) => b.id);
  r = await post('editor', e.id, `down:${before[0]}`);
  check('no JS: a block moves down', blocksOf(e.id)[1].id === before[0] && r.loc.includes(`#b${before[0]}`), r.loc);
  await post('editor', e.id, `up:${before[0]}`);
  await post('editor', e.id, `copy:${before[0]}`);
  check('no JS: a block is copied', blocksOf(e.id).length === before.length + 1);
  await post('editor', e.id, `remove:${blocksOf(e.id)[1].id}`);
  check('no JS: and removed', blocksOf(e.id).map((b) => b.id).join() === before.join());
  await post('editor', e.id, 'look:poster');
  check('no JS: a look is applied', JSON.parse(row(e.id).data).settings.look === 'poster');
  r = await post('editor', e.id, 'save', { [`b${idOf('button')}_url`]: 'javascript:alert(1)' });
  const exported = await get(`/api/admin/newsletters/${e.id}/export?as=html`, 'editor');
  check('a bad link never reaches the email', exported.status === 200 && !exported.text.includes('javascript:'), `${exported.status}`);
  validEmail('exported', exported.text);
  check('the export is not shown as a page on this site', /text\/plain|attachment/.test(`${exported.headers.get('content-type')} ${exported.headers.get('content-disposition')}`) && exported.headers.get('cache-control')?.includes('no-store'), `${exported.headers.get('content-type')}`);
  const text = await get(`/api/admin/newsletters/${e.id}/export?as=txt&download=1`, 'editor');
  check('plain text downloads', /attachment/.test(text.headers.get('content-disposition') ?? '') && text.text.includes('This week') && !text.text.includes('<table'));

  // Pictures.
  section('pictures');
  const publicUrl = `/media/newsletters/${storyPic.file}`;
  const shown = await get(publicUrl);
  check('a mentioned picture has a public address, kept for minutes so one taken down is soon gone', shown.status === 200 && shown.headers.get('cache-control') === 'public, max-age=300, must-revalidate', `${shown.status} ${shown.headers.get('cache-control')}`);
  check('the email uses it, absolute', exported.text.includes(`${BASE}${publicUrl}`));
  unpublish('synthetic-one');
  await sleep(1200);
  check('it still works after the story is unpublished', (await get(publicUrl)).status === 200);
  const page = (await get(`/admin/newsletters/${e.id}`, 'editor')).text;
  check('the unpublished story is pointed out, with a way to remove it', page.includes('no longer on the site') && page.includes('value="remove:1"'));
  check('and left out of the email', !(await get(`/api/admin/newsletters/${e.id}/export?as=html`, 'editor')).text.includes('Harvest supper'));
  check('it can’t be added again', (await post('editor', e.id, 'add-story:synthetic-one')).status !== 303 || blocksOf(e.id).filter((b) => b.slug === 'synthetic-one').length === 1);
  run("UPDATE stories SET status = 'live', rev = rev + 1 WHERE slug = 'synthetic-one'");
  await sleep(1200);

  const upload = (who, bytes, type, name) => { const f = new FormData(); f.set('page_user', String(PEOPLE[who].id)); f.set('file', new Blob([bytes], { type }), name); return req(who, 'POST', '/api/admin/newsletters/pictures', f); };
  r = await upload('editor', png(800, 600, 'SYNTHETIC-SECRET-PLACE'), 'image/png', 'a.png');
  const up = JSON.parse(r.text);
  check('a picture is uploaded', r.status === 200 && up.ok, r.text);
  check('its hidden information is gone', up.ok && !fs.readFileSync(path.join(dataDir, 'media', 'newsletters', up.file)).includes('SYNTHETIC-SECRET-PLACE'));
  check('a picture no edition mentions has no public address', (await get(`/media/newsletters/${up.file}`)).status === 404);
  check('but the builder can see it', (await get(`/api/admin/newsletters/picture/${up.file}`, 'editor')).status === 200 && [302, 401].includes((await get(`/api/admin/newsletters/picture/${up.file}`)).status));
  check('WebP is refused by the upload', !JSON.parse((await upload('editor', WEBP, 'image/webp', 'a.webp')).text).ok);
  check('a picture wider than 1200 pixels is refused', !JSON.parse((await upload('editor', png(1300, 10), 'image/png', 'w.png')).text).ok);
  check('something that is not a picture is refused', !JSON.parse((await upload('editor', Buffer.from('<svg onload=alert(1)>'), 'image/png', 's.png')).text).ok);
  for (const bad of ['..%2fx', '%2e%2e', 'x.png', `${'0'.repeat(64)}.svg`]) check(`no other file is served: ${bad}`, (await get(`/media/newsletters/${bad}`)).status === 404);
  r = await post('editor', e.id, 'add-story:synthetic-webp');
  check('no JS: a WebP photo is refused with a reason', r.status === 200 && /WebP/.test(r.text) && blocksOf(e.id).some((b) => b.slug === 'synthetic-webp' && !b.pic.file), `${r.status}`);
  const withFile = formOf((await get(`/admin/newsletters/${e.id}`, 'editor')).text);
  withFile.set(`b${idOf('picture')}_file`, new Blob([png(900, 500, 'SYNTHETIC-SECRET-TWO')], { type: 'image/png' }), 'b.png');
  r = await post('editor', e.id, 'save', {}, { from: withFile });
  const chosen = blocksOf(e.id).find((b) => b.type === 'picture').pic.file;
  check('no JS: an uploaded picture is kept and served', r.status === 303 && chosen && (await get(`/media/newsletters/${chosen}`)).status === 200, `${r.status} ${r.text.slice(0, 200)}`);
  await post('editor', e.id, `remove:${idOf('picture')}`);
  check('its address closes once nothing mentions it', (await get(`/media/newsletters/${chosen}`)).status === 404);
  const old = new Date(Date.now() - 3 * 86400000);
  for (const file of [chosen, storyPic.file]) fs.utimesSync(path.join(dataDir, 'media', 'newsletters', file), old, old);
  await stop(); await start();
  await get('/admin/newsletters', 'editor');
  for (let i = 0; i < 100 && fs.existsSync(path.join(dataDir, 'media', 'newsletters', chosen)); i++) await sleep(200);
  check('an unused copy is swept, a used one is not', !fs.existsSync(path.join(dataDir, 'media', 'newsletters', chosen)) && fs.existsSync(path.join(dataDir, 'media', 'newsletters', storyPic.file)));

  // A photo from the library: a live story's photo is one.
  await post('editor', e.id, 'add:picture');
  const libSha = one("SELECT p.sha256 AS h FROM story_photos p JOIN stories s ON s.id = p.story_id WHERE s.slug = 'synthetic-north'").h;
  const lib = idOf('picture');
  check('the builder offers library photos', (await get(`/admin/newsletters/${e.id}`, 'editor')).text.includes(`value="library:${libSha}"`));
  r = await post('editor', e.id, 'save', { [`b${lib}_source`]: `library:${libSha}`, [`b${lib}_alt`]: 'A made-up hillside' });
  const libPic = blocksOf(e.id).find((b) => b.id === lib)?.pic ?? {};
  check('no JS: a library photo is copied for email', r.status === 303 && !!libPic.file && libPic.from === `library:${libSha}` && (await get(`/media/newsletters/${libPic.file}`)).status === 200, `${r.status} ${JSON.stringify(libPic)}`);
  await post('editor', e.id, `remove:${lib}`);

  // Conflicts.
  section('conflicts, groups and the rest');
  const stale = formOf((await get(`/admin/newsletters/${e.id}`, 'editor')).text);
  await post('admin', e.id, 'save', { subject: 'Changed by the admin' });
  const version = row(e.id).version;
  r = await post('editor', e.id, 'save', { subject: 'My typed subject' }, { from: stale });
  check('a stale save is a conflict that keeps the typed words and says who', r.status === 409 && r.text.includes('My typed subject') && r.text.includes('Synthetic admin') && row(e.id).subject === 'Changed by the admin' && row(e.id).version === version, `${r.status}`);
  const apiSave = await req('editor', 'POST', `/api/admin/newsletters/${e.id}/save`, { version: '1', name: 'x', subject: 'y', preview: '', group: '', issue: '', status: 'open', data: row(e.id).data, page_user: String(PEOPLE.editor.id) });
  check('so is the scripted save', apiSave.status === 409 && !JSON.parse(apiSave.text).ok);
  const mixed = await post('editor', e.id, 'save', { page_user: String(PEOPLE.admin.id), subject: 'Mixed' });
  check('another person’s page is refused', mixed.status === 409 && row(e.id).subject !== 'Mixed');
  const cross = await fetch(`${BASE}/admin/newsletters/${e.id}`, { method: 'POST', headers: { Cookie: PEOPLE.editor.cookie, Origin: 'https://evil.invalid', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'do=delete&version=1', redirect: 'manual' });
  check('a cross-site post is refused', cross.status === 403);

  // Groups.
  const n = await create('north', 'North news', 'north');
  check('a communicator makes their group’s edition', n.status === 303, `${n.status} ${n.text.slice(0, 200)}`);
  const offered = (await get(`/admin/newsletters/${n.id}`, 'north')).text;
  check('the group’s stories are offered first and its name shows', offered.indexOf('data-story="synthetic-north"') > 0 && offered.indexOf('data-story="synthetic-north"') < offered.indexOf('data-story="synthetic-webp"') && offered.includes('Synthetic North'));
  for (const [who, id, status] of [['north', e.id, 404], ['south', n.id, 404], ['editor', n.id, 200], ['admin', n.id, 200]]) {
    check(`${who} on edition ${id}: ${status}`, (await get(`/admin/newsletters/${id}`, who)).status === status && (await get(`/api/admin/newsletters/${id}/export?as=txt`, who)).status === status);
  }
  check('another group’s edition can’t be saved, deleted or listed', (await req('south', 'POST', `/admin/newsletters/${n.id}`, { do: 'delete', version: String(row(n.id).version), page_user: String(PEOPLE.south.id) })).status === 404 && !!row(n.id) && !(await get('/admin/newsletters', 'south')).text.includes('North news'));
  for (const group of ['', 'south', 'nowhere']) check(`a communicator can’t make one for ${group || 'everyone'}`, (await create('north', 'Not allowed', group)).status !== 303);
  check('nor move theirs there', (await post('north', n.id, 'save', { group: 'south' })).status !== 303 && row(n.id).group_key === 'north');

  // Copy to newsletter.
  const choose = await get('/admin/newsletters/add?story=synthetic-one', 'north');
  check('“Copy to newsletter” offers only editions they may open', choose.status === 200 && choose.text.includes('North news') && !choose.text.includes('Synthetic edition'));
  r = await req('north', 'POST', '/admin/newsletters/add', { do: 'add', story: 'synthetic-one', edition: String(n.id), page_user: String(PEOPLE.north.id) });
  check('the story is copied in', r.status === 303 && blocksOf(n.id).some((b) => b.slug === 'synthetic-one'), `${r.status} ${r.text.slice(0, 200)}`);
  r = await req('north', 'POST', '/admin/newsletters/add', { do: 'add', story: 'synthetic-one', edition: String(e.id), page_user: String(PEOPLE.north.id) });
  check('not into another’s edition', r.status !== 303 && blocksOf(e.id).filter((b) => b.slug === 'synthetic-one').length === 1);
  const bulk = new FormData();
  bulk.set('do', 'choose'); bulk.append('slug', 'synthetic-one'); bulk.append('slug', 'synthetic-north');
  r = await req('editor', 'POST', '/admin/newsletters/add', bulk);
  check('bulk: the chooser names both stories', r.status === 200 && r.text.includes('synthetic-one') && r.text.includes('synthetic-north'), `${r.status}`);

  // Duplicate, done, delete.
  r = await post('editor', e.id, 'duplicate');
  const copy = Number(/(\d+)\?/.exec(r.loc)?.[1] ?? 0);
  check('an edition is duplicated, pictures and all', r.status === 303 && copy > e.id && row(copy).data === row(e.id).data && one('SELECT COUNT(*) AS n FROM newsletter_edition_pictures WHERE edition_id = ?', copy).n > 0, r.loc);
  await post('editor', copy, 'done');
  check('marked done', row(copy).status === 'done');
  check('deleting asks first', (await get(`/admin/newsletters/${copy}?confirm=delete`, 'editor')).text.includes('Delete the edition') && !!row(copy));
  r = await post('editor', copy, 'delete');
  check('and deletes', r.status === 303 && !row(copy), `${r.status}`);
  const audit = q("SELECT action, detail, target FROM audit_log WHERE action LIKE 'newsletter.%'");
  check('the audit log has each step with ids only', ['newsletter.create', 'newsletter.save', 'newsletter.delete', 'newsletter.duplicate'].every((a) => audit.some((x) => x.action === a)) && !/Synthetic|harvest|North/i.test(JSON.stringify(audit)), JSON.stringify(audit).slice(0, 300));

  await findings();

  // Made by a newer version.
  run('UPDATE newsletter_editions SET data = ? WHERE id = ?', JSON.stringify({ v: 9, settings: {}, blocks: [{ id: 1, type: 'hologram' }] }), n.id);
  const newer = await get(`/admin/newsletters/${n.id}`, 'north');
  const stored = row(n.id).data;
  await post('north', n.id, 'save', { subject: 'Overwrite' });
  check('an edition from a newer version is read only', newer.text.includes('newer version') && row(n.id).data === stored && row(n.id).subject !== 'Overwrite');

  check('no story or draft was changed by any of it', q('SELECT COUNT(*) AS n FROM drafts')[0].n === JSON.parse(drafts)[0].length);
}

/** The findings of the review of this builder that the server answers for. */
async function findings() {
  section('photos, conflicts and lists, again');
  const media = (file) => path.join(dataDir, 'media', 'newsletters', file);
  const apiFields = (id, over = {}) => { const x = row(id); return { version: String(x.version), name: x.name, subject: x.subject, preview: x.preview, group: x.group_key, issue: String(x.issue ?? ''), date: x.date_label, status: x.status, data: x.data, page_user: String(PEOPLE.editor.id), ...over }; };
  const apiSave = async (id, fields) => { const r = await req('editor', 'POST', `/api/admin/newsletters/${id}/save`, fields); return { status: r.status, ...JSON.parse(r.text) }; };

  // M1: the true size of a photo kept as it came.
  story('synthetic-two', 'A made-up walk with two photos', { photo: png(1600, 1000, '', 3), alt: 'The first made-up photo', more: [[png(900, 700, '', 90), 'The second made-up photo']] });
  const e = await create('editor', 'Findings');
  await req('editor', 'POST', '/admin/newsletters/add', { do: 'add', story: 'synthetic-two', edition: String(e.id), page_user: String(PEOPLE.editor.id) });
  let pic = blocksOf(e.id)[0].pic;
  check('a copied photo keeps its true size and is marked', pic.w === 1600 && pic.h === 1000 && pic.raw === true, JSON.stringify(pic));
  let page = (await get(`/admin/newsletters/${e.id}`, 'editor')).text;
  check('the checklist says it is still full size', page.includes('full-size original'));
  const claimed = JSON.parse(row(e.id).data);
  Object.assign(claimed.blocks[0].pic, { w: 1200, h: 750, raw: false });
  await apiSave(e.id, apiFields(e.id, { data: JSON.stringify(claimed) }));
  check('a browser can’t say otherwise', blocksOf(e.id)[0].pic.w === 1600 && blocksOf(e.id)[0].pic.raw === true);

  // M5: another photo of the story brings its own description.
  const bid = blocksOf(e.id)[0].id;
  await post('editor', e.id, 'save', { [`b${bid}_source`]: 'story:synthetic-two:1' });
  pic = blocksOf(e.id)[0].pic;
  const html = (await get(`/api/admin/newsletters/${e.id}/export?as=html`, 'editor')).text;
  check('the second photo is described by its own words', pic.from === 'story:synthetic-two:1' && html.includes('alt="The second made-up photo"') && !html.includes('The first made-up photo'), JSON.stringify(pic));

  // M2: the export above kept it. Nothing done later takes a picture out of an email that may have been sent.
  await post('editor', e.id, `remove:${bid}`);
  check('a picture of an exported email keeps its address', blocksOf(e.id).length === 0 && (await get(`/media/newsletters/${pic.file}`)).status === 200);
  const d = await create('editor', 'Done edition');
  await post('editor', d.id, 'add-story:synthetic-two');
  const donePic = blocksOf(d.id)[0].pic.file;
  await post('editor', d.id, 'done');
  page = (await get(`/admin/newsletters/${d.id}`, 'editor')).text;
  check('a done edition suggests a duplicate', /marked as done[\s\S]{0,200}Duplicate edition/.test(page));
  await post('editor', d.id, 'open');
  await post('editor', d.id, `remove:${blocksOf(d.id)[0].id}`);
  check('so does one of an edition that was done, opened again and changed', (await get(`/media/newsletters/${donePic}`)).status === 200 && one('SELECT kept FROM newsletter_edition_pictures WHERE edition_id = ? AND file = ?', d.id, donePic)?.kept === 1);
  const dup = Number(/(\d+)\?/.exec((await post('editor', d.id, 'duplicate')).loc)?.[1] ?? 0);
  check('a duplicate holds only its own pictures', dup > 0 && one('SELECT COUNT(*) AS n FROM newsletter_edition_pictures WHERE edition_id = ?', dup).n === 0);

  // M4: the answer to a save was lost and the same is sent again.
  const send = apiFields(e.id, { subject: 'Sent twice' });
  const first = await apiSave(e.id, send), second = await apiSave(e.id, send);
  check('the same save sent again is a success', first.ok && second.ok && second.version === first.version && row(e.id).version === first.version, JSON.stringify(second));
  check('different words at the old version are still a conflict', (await apiSave(e.id, { ...send, subject: 'Something else' })).status === 409 && row(e.id).subject === 'Sent twice');

  // L1: the conflict page shows what was typed as the kind of block it was typed in.
  const l1 = await create('editor', 'Kinds');
  await post('editor', l1.id, 'add:quote');
  const typed = formOf((await get(`/admin/newsletters/${l1.id}`, 'editor')).text);
  const qid = blocksOf(l1.id)[0].id;
  typed.set(`b${qid}_text`, 'My typed quote');
  const other = JSON.parse(row(l1.id).data);
  other.blocks = [{ ...D.newBlock('divider', qid) }];
  await apiSave(l1.id, apiFields(l1.id, { data: JSON.stringify(other) }));
  let r = await post('editor', l1.id, 'save', {}, { from: typed });
  check('a conflict keeps a typed block as its own kind', r.status === 409 && r.text.includes('My typed quote') && r.text.includes(`name="b${qid}_type" value="quote"`), `${r.status}`);

  // L3
  await post('editor', e.id, 'save', { date: 'Winter 2027 *|X|*' });
  check('the date line is the person’s to choose', row(e.id).date_label === 'Winter 2027 *|X|*' && /Winter 2027 \* \| ?X/.test((await get(`/api/admin/newsletters/${e.id}/export?as=txt`, 'editor')).text), (await get(`/api/admin/newsletters/${e.id}/export?as=txt`, 'editor')).text.slice(0, 80));
  check('a new edition starts with this month', new RegExp(`^[A-Z][a-z]+ \\d{4}$`).test(row(l1.id).date_label), row(l1.id).date_label);
  check('a date line that is too long is refused', (await apiSave(e.id, apiFields(e.id, { date: 'x'.repeat(61) }))).status === 400);

  // M8: more stories than one list holds.
  for (let i = 0; i < 45; i++) story(`synthetic-many-${i}`, `Made-up garden day number ${i}`, { photo: null, date: '2026-11-05' });
  story('synthetic-percent', 'A made-up 100% garden', { photo: null, date: '2020-01-01', group: 'south' });
  const find = async (query, who = 'editor', edition = e.id) => JSON.parse((await get(`/api/admin/newsletters/stories?edition=${edition}&${query}`, who)).text);
  let found = await find('');
  check('the list says how many there are', found.items.length === 40 && found.total > 45 && (await get(`/admin/newsletters/${e.id}`, 'editor')).text.includes(`Showing 40 of ${found.total} stories on the site.`), `${found.items.length} ${found.total}`);
  check('the search reaches a story that is not listed', !found.items.some((x) => x.slug === 'synthetic-percent') && (await find('q=100%25')).items.map((x) => x.slug).join() === 'synthetic-percent');
  check('a percent sign or underscore is only a letter', (await find('q=%25')).total === (await find('q=100%25')).total && (await find('q=garden_day')).total === 0);
  check('“Stories from” looks at every story', (await find('from=south')).items.map((x) => x.slug).join() === 'synthetic-percent' && (await find('from=nowhere')).total === found.total);
  found = await find('q=garden+day&page=2');
  check('the next page has the rest', found.page === 2 && found.items.length === 5 && (await find('q=garden+day&page=999999')).page !== 999999);
  unpublish('synthetic-many-1');
  check('a story off the site is not found', (await find('q=number+1')).items.every((x) => x.slug !== 'synthetic-many-1'));
  check('the search is for people who may open the edition', (await get(`/api/admin/newsletters/stories?edition=${e.id}`, 'north')).status === 404 && (await get(`/api/admin/newsletters/stories?edition=${e.id}`, 'writer')).status === 403 && [302, 303, 401].includes((await get(`/api/admin/newsletters/stories?edition=${e.id}`)).status));
  r = await post('editor', e.id, 'find', { find: '100% <b>', subject: 'Typed before searching' });
  check('no JS: searching saves what is typed', r.status === 303 && row(e.id).subject === 'Typed before searching' && r.loc.includes('q=100%25+%3Cb%3E'), r.loc);
  check('no JS: and says when nothing matches', (await get(r.loc.split('#')[0], 'editor')).text.includes('No story on the site matches.'));
  r = await post('editor', e.id, 'find', { find: 'garden day' });
  page = (await get(r.loc.split('#')[0], 'editor')).text;
  check('no JS: the found stories are listed, with a way on', page.includes('data-story="synthetic-many-44"') && page.includes('value="find:2"') && !page.includes('data-story="synthetic-two"'));

  // M9: other requests are answered while many pictures are copied, and there is a limit on the space.
  const heavy = [];
  for (let i = 0; i < 12; i++) { heavy.push(`synthetic-heavy-${i}`); story(heavy[i], `A made-up heavy photo ${i}`, { photo: png(1500, 1000, '', i * 9, 0), date: '2020-02-02' }); }
  const h = await create('editor', 'Heavy');
  const form = new FormData();
  for (const [k, v] of [['do', 'add'], ['edition', String(h.id)], ['page_user', String(PEOPLE.editor.id)], ...heavy.map((x) => ['story', x])]) form.append(k, v);
  let finished = false, answered = 0;
  const adding = req('editor', 'POST', '/admin/newsletters/add', form).then((x) => { finished = true; return x; });
  while (!finished) { await get('/api/navigation'); if (!finished) answered++; }
  r = await adding;
  check('twelve photos are added in one step', r.status === 303 && blocksOf(h.id).length === 12 && row(h.id).version === 2, `${r.status} ${row(h.id).version}`);
  check('and the site keeps answering meanwhile', answered >= 3, String(answered));
  await stop();
  process.env.NEWSLETTER_PERSON_BYTES = String(one('SELECT SUM(bytes) AS n FROM newsletter_pictures WHERE created_by = ?', PEOPLE.editor.id).n + 1000);
  await start();
  const upload = (who, bytes) => { const f = new FormData(); f.set('page_user', String(PEOPLE[who].id)); f.set('file', new Blob([bytes], { type: 'image/png' }), 'a.png'); return req(who, 'POST', '/api/admin/newsletters/pictures', f); };
  r = await upload('editor', png(700, 500, '', 200, 0));
  check('one person’s space has an end, said plainly', !JSON.parse(r.text).ok && /space/.test(r.text) && JSON.parse((await upload('admin', png(700, 500, '', 201, 0))).text).ok, r.text);
  await stop();
  delete process.env.NEWSLETTER_PERSON_BYTES;
  process.env.NEWSLETTER_TOTAL_BYTES = '1000';
  await start();
  const before = fs.readdirSync(path.dirname(media('x'))).length;
  r = await upload('admin', png(700, 500, '', 202, 0));
  check('so has everyone’s together, and no file is left', !JSON.parse(r.text).ok && /space/.test(r.text) && fs.readdirSync(path.dirname(media('x'))).length === before, r.text);
  check('a picture already kept can still be used', JSON.parse((await upload('admin', png(700, 500, '', 201, 0))).text).ok);
  await stop();
  delete process.env.NEWSLETTER_TOTAL_BYTES;
  await start();

  // A photo kept for an email already sent can be taken down on purpose.
  {
    const k = await create('editor', 'Sent once'), other = await create('editor', 'Other one');
    await post('editor', k.id, 'add-story:synthetic-two');
    await post('editor', other.id, 'add-story:synthetic-two');
    const file = blocksOf(k.id)[0].pic.file, address = `/media/newsletters/${file}`, key = 'story:synthetic-two';
    const down = (id, who = 'editor', photo = key) => req(who, 'POST', `/admin/newsletters/${id}`, { do: 'takedown', photo, page_user: String(PEOPLE[who].id) });
    await post('editor', k.id, 'done');
    check('taking down a photo that is still in the edition is refused', (await down(k.id)).status === 400 && (await get(address)).status === 200);
    await post('editor', k.id, `remove:${blocksOf(k.id)[0].id}`);
    check('a finished edition keeps a removed photo', blocksOf(k.id).length === 0 && (await get(address)).status === 200);
    const there = (await get(`/admin/newsletters/${k.id}`, 'editor')).text;
    check('the edition lists it with a way to take it down', there.includes('Photos kept for sent emails') && there.includes(`confirm=${encodeURIComponent(`photo:${key}`)}`));
    const ask = (await get(`/admin/newsletters/${k.id}?confirm=${encodeURIComponent(`photo:${key}`)}`, 'editor')).text;
    check('it asks first, and says what happens to sent emails', ask.includes('id="nl-takedown"') && ask.includes('Emails already sent will show an empty space'));
    check('the note before unpublishing says how', /then use “Take down” under Send/.test((await get('/admin/published?q=two+photos', 'editor')).text));
    r = await down(k.id);
    check('while another edition has it, that is said and it stays', r.loc.endsWith('n=downelse') && (await get(address)).status === 200, `${r.status} ${r.loc}`);
    check('a second time is refused', (await down(k.id)).status === 400);
    check('a made-up one too', (await down(other.id, 'editor', "file:' OR 1=1")).status === 400);
    await req('editor', 'POST', `/admin/newsletters/${other.id}`, { do: 'takedown', photo: key, page_user: String(PEOPLE.admin.id) }).then((x) => check('another person’s page is refused', x.status === 409));
    await get(`/api/admin/newsletters/${other.id}/export?as=html`, 'editor');
    await post('editor', other.id, `remove:${blocksOf(other.id)[0].id}`);
    check('an exported edition keeps it as well', (await get(address)).status === 200);
    for (const id of q('SELECT DISTINCT edition_id AS id FROM newsletter_edition_pictures WHERE file = ? AND edition_id <> ?', file, other.id)) run('DELETE FROM newsletter_editions WHERE id = ?', id.id);
    r = await down(other.id);
    check('taken down from the last one, its address closes', r.loc.endsWith('n=down') && (await get(address)).status === 404, `${r.status} ${r.loc}`);
    const entry = one("SELECT detail FROM audit_log WHERE action = 'newsletter.photo_down' ORDER BY id DESC");
    check('the audit entry holds no name or file', !!entry && !/synthetic|jpg|png/.test(String(entry.detail)), JSON.stringify(entry));
    // A cut upload: the whole copy and the cut one go together.
    {
      const cutEd = await create('editor', 'Cut upload'), [a, b] = ['c', 'd'].map((x) => `${x.repeat(64)}.png`);
      for (const name of [a, b]) {
        fs.writeFileSync(path.join(dataDir, 'media', 'newsletters', name), png(640, 400, '', 3));
        run('INSERT INTO newsletter_pictures (file, width, height, bytes, raw, created_by, created_at) VALUES (?, 640, 400, 100, 0, ?, ?)', name, PEOPLE.editor.id, Date.now());
      }
      const api = async (blocks, status) => JSON.parse((await req('editor', 'POST', `/api/admin/newsletters/${cutEd.id}/save`, { version: String(row(cutEd.id).version), name: 'Cut upload', subject: '', preview: '', group: '', issue: '', date: '', status, page_user: String(PEOPLE.editor.id), data: D.serializeData({ settings: D.DEFAULT_SETTINGS, blocks, next: 9 }) })).text);
      const block = { ...D.newBlock('picture', 1), pic: { ...D.NO_PIC, full: a, file: b, w: 640, h: 400, from: 'upload', alt: 'x' } };
      const first = await api([block], 'done'), second = await api([], 'done');
      check('the save says which photos are kept for sent emails', first.ok && first.kept.length === 0 && second.kept?.length === 1 && second.kept[0].files.length === 2, JSON.stringify([first, second]));
      const v = row(cutEd.id).version;
      r = await down(cutEd.id, 'editor', second.kept[0].key);
      check('both copies of a cut photo close together', r.loc.endsWith('n=down') && (await get(`/media/newsletters/${a}`)).status === 404 && (await get(`/media/newsletters/${b}`)).status === 404, r.loc);
      check('a builder left open can’t put it back', row(cutEd.id).version === v + 1 && (await req('editor', 'POST', `/api/admin/newsletters/${cutEd.id}/save`, { version: String(v), name: 'Cut upload', status: 'done', page_user: String(PEOPLE.editor.id), data: D.serializeData({ settings: D.DEFAULT_SETTINGS, blocks: [block], next: 9 }) })).status === 409 && (await get(`/media/newsletters/${b}`)).status === 404);
    }
    // A photo that could not be copied is said after "Copy to newsletter" as well.
    await stop();
    process.env.NEWSLETTER_PERSON_BYTES = '1000';
    await start();
    const full = await create('editor', 'No room');
    const f = new FormData();
    for (const [a, b] of [['do', 'add'], ['edition', String(full.id)], ['page_user', String(PEOPLE.editor.id)], ['story', 'synthetic-three']]) f.append(a, b);
    story('synthetic-three', 'A made-up third day', { photo: png(640, 480, '', 77, 0) });
    await sleep(1200);
    r = await req('editor', 'POST', '/admin/newsletters/add', f);
    check('a story added without its photo is said', r.status === 303 && blocksOf(full.id).length === 1 && !blocksOf(full.id)[0].pic.file && (await get(r.loc, 'editor')).text.includes('One story was added without a photo.'), `${r.status} ${r.loc}`);
    await stop();
    delete process.env.NEWSLETTER_PERSON_BYTES;
    await start();
  }

  // L8
  feature('newsletters', 'groups', 'languages');
  run("INSERT INTO language_settings (id, version, main, offered, updated_at) VALUES (1, 1, 'en', '[\"es\"]', 1)");
  story('synthetic-spanish', 'Una cena inventada', { photo: null, language: 'es' });
  await sleep(1200);
  const l8 = await create('editor', 'Languages');
  await post('editor', l8.id, 'add-story:synthetic-spanish');
  page = (await get(`/admin/newsletters/${l8.id}?q=cena`, 'editor')).text;
  check('the story list names the language', /data-story="synthetic-spanish"[\s\S]*?Spanish/.test(page));
  check('the email marks that story’s words', /lang="es"/.test((await get(`/api/admin/newsletters/${l8.id}/export?as=html`, 'editor')).text));

  // L9: pictures in "See the dashboard as this role".
  const look = await req('admin', 'POST', '/admin/roles', { action: 'view', role: 'editor', page_user: String(PEOPLE.admin.id) });
  const cookie = /__Host-imc_view=[^;]*/.exec((look.headers.getSetCookie?.() ?? []).join('\n'))?.[0];
  const seen = await fetch(`${BASE}/api/admin/newsletters/picture/${donePic}`, { headers: { Cookie: `${PEOPLE.admin.cookie}; ${cookie}` }, redirect: 'manual' });
  check('the preview’s pictures show while looking as a role', !!cookie && seen.status === 200, `${look.status} ${cookie} ${seen.status}`);

  // L10
  const people = (await get('/admin/editors', 'admin')).text;
  check('extras say how far the newsletter permission reaches', /value="newsletter\.edit"[^>]*data-scopes="all group"/.test(people) && /value="newsletter\.edit"[^>]*>[^<]*only\)/.test(people), /<option[^>]*newsletter\.edit[^>]*>[^<]*/.exec(people)?.[0]);

  // L11
  withDb((db) => { const add = db.prepare("INSERT INTO newsletter_editions (name, data, created_at, updated_at) VALUES (?, '{\"v\":1,\"blocks\":[]}', ?, ?)"); for (let i = 0; i < 40; i++) add.run(`Older edition ${i}`, i + 1, i + 1); });
  const list = (await get('/admin/newsletters/add?story=synthetic-two', 'editor')).text;
  check('every open edition can be chosen', Array.from({ length: 40 }, (_, i) => `Older edition ${i}<`).every((x) => list.includes(x)));
  const oldest = one("SELECT id FROM newsletter_editions WHERE name = 'Older edition 0'").id;
  r = await req('editor', 'POST', '/admin/newsletters/add', { do: 'add', story: 'synthetic-two', edition: 'older', older: String(oldest), page_user: String(PEOPLE.editor.id) });
  check('an older one too', r.status === 303 && blocksOf(oldest).length === 1, `${r.status}`);

  // L12
  const published = async (who) => (await get('/admin/published?q=two+photos', who)).text;
  const note = /A copy of its photo stays in the newsletter/;
  check('unpublishing names the editions that keep a copy', note.test(await published('editor')) && (await published('editor')).includes('“Older edition 0”') && /data-confirm="[^"]*“Older edition 0”/.test(await published('editor')));
  r = await req('editor', 'POST', '/admin/bulk', { action: 'unpublish', slug: 'synthetic-two' });
  check('in bulk too', note.test(r.text), `${r.status} ${r.text.slice(0, 200)}`);
  feature('groups');
  await sleep(1200);
  check('while newsletters are off no edition is named, but the copy is still pointed out', !(await published('editor')).includes('“Older edition 0”') && /A copy of its photo stays in (a newsletter edition|\d+ newsletter editions) you can’t open here/.test(await published('editor')));
  check('someone who can turn them on is told that', /turn Email newsletters on under Features/.test(await published('admin')) && !/Ask an administrator if the photo/.test(await published('admin')));
  feature('newsletters', 'groups');
  await sleep(1200);
}

// ================= 4. the browser =================
const LONG = 'Members gather through a long rainy weekend to rebuild the community garden beside the school, and stay late to share supper';
async function browserChecks() {
  section('the browser');
  if (!process.env.PLAYWRIGHT_ROOT) { console.log('SKIP  browser checks (set PLAYWRIGHT_ROOT)'); return; }
  if (!findPlaywright()) return;
  const require = createRequire(path.join(process.env.PLAYWRIGHT_ROOT, 'node_modules', 'x.js'));
  const { chromium } = await import(pathToFileURL(require.resolve('playwright')).href).then((m) => m.default ?? m);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  const axe = process.env.AXE_JS ? fs.readFileSync(process.env.AXE_JS, 'utf8') : '';
  if (!axe) console.log('SKIP  axe (set AXE_JS)');
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  if (!server || server.exitCode !== null || server.signalCode !== null) await start();
  withDb((d) => { if (!PEOPLE.editor) { person(d, 'editor', { access: 'full' }); person(d, 'admin', { admin: true, access: 'full' }); } });
  feature('newsletters');
  run("UPDATE stories SET status = 'unpublished', rev = rev + 1 WHERE slug LIKE 'synthetic-many-%' OR slug LIKE 'synthetic-heavy-%'");
  await sleep(1200);
  story('synthetic-short', 'Picnic', { dek: 'Short.' });
  story('synthetic-long', LONG, { dek: `${LONG}. ${LONG}.`, announcement: JSON.stringify({ kind: 'event', eventDate: '2027-03-10', location: 'Hall', links: [] }) });
  // A real WebP photo, made by the browser itself.
  {
    const p = await browser.newPage();
    const b64 = await p.evaluate(async () => { const c = document.createElement('canvas'); c.width = 1800; c.height = 1200; const g = c.getContext('2d'); g.fillStyle = '#2b6f6a'; g.fillRect(0, 0, 1800, 1200); g.fillStyle = '#f2b441'; g.fillRect(200, 300, 700, 500); return c.toDataURL('image/webp').split(',')[1]; });
    story('synthetic-bigwebp', 'A made-up WebP harvest', { photo: Buffer.from(b64, 'base64'), ext: 'webp' });
    await p.close();
  }
  const errors = [];
  const open = async (who, { width = 1280, height = 900, ...options } = {}) => {
    const context = await browser.newContext({ viewport: { width, height }, ...options });
    const [name, value] = PEOPLE[who].cookie.split('=');
    await context.addCookies([{ name, value, domain: 'localhost', path: '/', secure: true }]);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/status of (400|403|404|409)|Blocked script execution|net::ERR_FAILED/.test(m.text())) errors.push(m.text()); });
    return { context, page };
  };
  const shot = async (page, name, opts = {}) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), ...opts }); };
  const axeCheck = async (page, name) => {
    if (!axe) return;
    await page.addScriptTag({ content: axe });
    // The preview is the person's own email, in their own colors; the frame's contents are checked as an email above.
    const found = await page.evaluate(async () => (await window.axe.run({ exclude: [['#nl-frame']] }, { resultTypes: ['violations'] })).violations.map((v) => ({ id: v.id, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) })));
    check(`axe: ${name}`, found.length === 0, JSON.stringify(found).slice(0, 700));
  };
  const ready = (page) => page.waitForSelector('#nl-form[data-ready]');
  const frameText = (page) => page.frameLocator('#nl-frame').locator('body').innerText();
  const until = async (page, fn, ms = 8000) => { for (let t = 0; t < ms; t += 100) { if (await fn()) return true; await sleep(100); } return false; };

  const e = await create('editor', 'Browser edition');
  const { context: c1, page } = await open('editor');
  await page.goto(`${BASE}/admin/newsletters/${e.id}`);
  await ready(page);
  const names = () => page.$$eval('#nl-blocks legend', (l) => l.map((x) => x.textContent.replace(/^Block \d+ of \d+: /, '')));
  const save = async () => { await page.click('[data-save]'); return until(page, async () => (await page.textContent('[data-status]')) === 'Saved.'); };

  await page.click('button[value="add-story:synthetic-bigwebp"]');
  check('a story is added without reloading', await until(page, async () => (await names()).join() === 'Story'));
  check('its WebP photo is copied as JPEG or PNG in the browser', await until(page, () => page.$eval('#nl-blocks .nl-thumb', (i) => /\/picture\/[0-9a-f]{64}\.(jpg|png)$/.test(i.getAttribute('src'))).catch(() => false)));
  check('the preview shows it', await until(page, async () => (await frameText(page)).includes('A made-up WebP harvest')));
  check('it saves', await save(), await page.textContent('[data-status]'));
  const pic = blocksOf(e.id)[0].pic;
  const file = fs.readFileSync(path.join(dataDir, 'media', 'newsletters', pic.file));
  check('the copy is at most 1200 pixels wide, with no hidden information', pic.w === 1200 && !/Exif|<x:xmpmeta/.test(file.toString('latin1')), JSON.stringify(pic));
  await page.click('button[value="add:heading"]');
  await page.click('button[value="add:text"]');
  await page.fill('#nl-blocks li:last-child textarea', 'Typed **here** and shown beside.');
  check('typing shows in the preview', await until(page, async () => (await frameText(page)).includes('Typed here and shown beside.')));
  check('focus stays where it was typed', await page.evaluate(() => document.activeElement?.tagName === 'TEXTAREA'));

  // Keyboard, drag, undo.
  await page.locator('#nl-blocks li:last-child [data-drag]').focus();
  await page.keyboard.press('ArrowUp');
  check('the arrow keys on the handle move a block', (await names()).join() === 'Story,Text,Heading' && await page.evaluate(() => document.activeElement?.matches('[data-drag]')));
  check('and it is announced', await until(page, async () => /Now block 2 of 3/.test(await page.textContent('#nl-live'))));
  const handle = await page.locator('#nl-blocks li:nth-child(3) [data-drag]');
  await handle.scrollIntoViewIfNeeded();
  const from = await handle.boundingBox();
  await page.mouse.move(from.x + 10, from.y + 10);
  await page.mouse.down();
  const first = await page.locator('#nl-blocks li:first-child').boundingBox();
  await page.mouse.move(from.x + 10, Math.max(90, first.y + 5), { steps: 8 });
  await page.mouse.move(from.x + 10, 40);
  await until(page, async () => (await page.locator('#nl-blocks li:first-child').boundingBox()).y > 60);
  await page.mouse.move(from.x + 11, Math.max(5, (await page.locator('#nl-blocks li:first-child').boundingBox()).y + 4));
  await page.mouse.up();
  check('dragging moves a block', (await names())[0] === 'Heading', (await names()).join());
  await page.click('[data-undo]');
  check('undo puts it back', (await names()).join() === 'Story,Text,Heading', (await names()).join());
  await page.click('[data-redo]');
  check('redo does it again', (await names())[0] === 'Heading');
  await page.click('#nl-blocks li:first-child button[value^="remove:"]');
  check('removing is undone', (await names()).length === 2 && (await page.click('[data-undo]'), (await names()).length === 3));

  // Leave warning and conflict.
  const guarded = () => page.evaluate(() => { const ev = new Event('beforeunload', { cancelable: true }); dispatchEvent(ev); return ev.defaultPrevented; });
  check('leaving warns while unsaved', await guarded());
  await save();
  check('and not once saved', !(await guarded()));
  await post('editor', e.id, 'save', { subject: 'Changed elsewhere' });
  await page.click('[role=tab][data-tab=Send]');
  await page.fill('#nl-subject', 'My words here');
  await page.click('[data-save]');
  check('a conflict keeps what is typed and says who', await until(page, async () => /saved this edition/.test(await page.textContent('[data-status]'))) && await page.inputValue('#nl-subject') === 'My words here', await page.textContent('[data-status]'));
  check('and still warns on leaving', await guarded());
  page.on('dialog', (d) => d.accept());
  await page.goto(`${BASE}/admin/newsletters/${e.id}`);
  await ready(page);

  // Copy and download.
  await c1.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.click('[role=tab][data-tab=Send]');
  await page.click('[data-copy=html]');
  check('“Copy the HTML” copies the email', await until(page, async () => (await page.evaluate(() => navigator.clipboard.readText())).includes(E.UNSUBSCRIBE_MARKER)));
  check('with a warning about what the service must fill', await page.isVisible('.nl-warn >> text=must fill'));
  await page.click('[data-copy=txt]');
  check('and the plain text', await until(page, async () => !(await page.evaluate(() => navigator.clipboard.readText())).includes('<table')));
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('text=Download the HTML')]);
  check('download gives a file', download.suggestedFilename().endsWith('.html'));

  // Phone and computer.
  await page.click('[data-view=phone]');
  check('the phone preview is 375 wide', await page.$eval('#nl-frame', (f) => f.offsetWidth) === 375);
  check('the preview runs no script', await page.getAttribute('#nl-frame', 'sandbox') === 'allow-same-origin');
  await page.click('[data-view=computer]');

  // ---------- the review's findings in the browser ----------
  section('pictures under way, saves and fields');
  {
    const f = await create('editor', 'Under way');
    const { context: c2, page: p } = await open('editor');
    let gate = null, openGate = () => {};
    const hold = () => { gate = new Promise((done) => { openGate = () => { gate = null; done(); }; }); };
    let uploads = 0;
    await p.route('**/api/admin/newsletters/pictures', async (route) => { uploads++; if (gate) await gate; await route.continue().catch(() => {}); });
    const go = async (id = f.id) => { await p.goto(`${BASE}/admin/newsletters/${id}`); await ready(p); };
    const saveIt = async () => { await p.click('[data-save]'); return until(p, async () => (await p.textContent('[data-status]')) === 'Saved.'); };
    const quiet = async () => { for (let n = -1; n !== uploads;) { n = uploads; await sleep(700); } };
    const file = (hue) => ({ name: 'u.png', mimeType: 'image/png', buffer: png(500, 300, '', hue) });
    const focused = () => p.evaluate(() => document.activeElement?.getAttribute('name') ?? document.activeElement?.tagName);
    p.on('dialog', (d) => d.accept());
    await go();

    // B1: the block a picture was for is gone, and another took its place.
    await p.click('button[value="add:picture"]');
    hold();
    await p.setInputFiles('#nl-blocks li:last-child input[data-upload]', file(5));
    check('the upload is under way', await until(p, () => uploads === 1));
    await p.click('#nl-blocks li:last-child button[value^="remove:"]');
    await p.click('button[value="add:picture"]');
    openGate();
    await quiet();
    check('a picture never lands on the block that came after', await p.locator('.nl-thumb').count() === 0);
    await saveIt();
    check('nor in what is saved', blocksOf(f.id).length === 1 && !blocksOf(f.id)[0].pic.file, JSON.stringify(blocksOf(f.id)));
    await p.click('#nl-blocks li:last-child button[value^="remove:"]');
    hold();
    const was = uploads;
    await p.click('button[value="add-story:synthetic-bigwebp"]');
    await until(p, () => uploads > was);
    await p.click('#nl-blocks li:last-child button[value^="remove:"]');
    await p.click('button[value="add-story:synthetic-short"]');
    openGate();
    await quiet();
    await saveIt();
    check('a story’s photo stays with its story', blocksOf(f.id).length === 1 && blocksOf(f.id)[0].pic.from === 'story:synthetic-short:0', JSON.stringify(blocksOf(f.id)));

    // Undo: a copy made by itself is no step of its own, and is there again after redo.
    await p.click('button[value="add-story:synthetic-bigwebp"]');
    await until(p, async () => (await p.locator('.nl-thumb').count()) === 2);
    await p.click('[data-undo]');
    check('one undo takes the story away', await p.locator('#nl-blocks > li').count() === 1);
    await p.click('[data-redo]');
    check('redo brings it back with its picture', await until(p, async () => (await p.locator('.nl-thumb').count()) === 2));
    // Undo while its copy is being made, then something else: the number is not used again.
    await p.click('[data-undo]');
    await p.click('button[value="add:text"]');
    const ids = await p.$$eval('#nl-blocks > li', (l) => l.map((x) => Number(x.dataset.block)));
    check('a number given before an undo is not given again', ids[1] > Math.max(...blocksOf(f.id).map((b) => b.id)) + 1, ids.join());

    // B2: a picture that becomes ready leaves the caret where it is.
    await p.click('button[value="add:picture"]');
    const text = p.locator('#nl-blocks textarea').last();
    await text.fill('Hello friends');
    hold();
    const at = uploads;
    await p.setInputFiles('#nl-blocks li:last-child input[data-upload]', file(40));
    await until(p, () => uploads > at);
    await text.focus();
    await text.evaluate((t) => t.setSelectionRange(5, 5));
    await p.keyboard.type(' good');
    openGate();
    check('the picture arrives while someone types', await until(p, async () => (await p.locator('.nl-thumb').count()) === 2));
    await p.keyboard.type(' old');
    check('nothing typed is lost and the caret stays', await text.inputValue() === 'Hello good old friends' && await text.evaluate((t) => t === document.activeElement && t.selectionStart === 14), await text.inputValue());
    await saveIt();
    check('and it is saved', blocksOf(f.id).find((b) => b.type === 'text').text === 'Hello good old friends' && !!blocksOf(f.id).find((b) => b.type === 'picture').pic.file);

    const source = p.locator('#nl-blocks li:last-child [data-source]');
    await source.focus();
    const thumb = await p.locator('#nl-blocks li:last-child .nl-thumb').getAttribute('src');
    await source.selectOption('story:synthetic-short:0');
    await until(p, async () => (await p.locator('#nl-blocks li:last-child .nl-thumb').getAttribute('src').catch(() => thumb)) !== thumb);
    check('focus stays on the photo list after a photo is chosen', /_source$/.test(await focused()), await focused());
    check('the description that came with the photo is shown', (await p.locator('#nl-blocks li:last-child input[name$=_alt]').getAttribute('placeholder')) === 'A made-up photo');
    await p.locator('#nl-blocks li:last-child button[value^="nopic:"]').click();
    check('focus moves to the photo list after “Remove the picture”', /_source$/.test(await focused()) && await p.locator('#nl-blocks li:last-child .nl-thumb').count() === 0, await focused());
    await p.locator('#nl-blocks li:first-child input[name$=_title]').fill('Our own words');
    await p.locator('#nl-blocks li:first-child button[value^="words:"]').click();
    check('focus moves to the title after “Use the story’s words again”', /_title$/.test(await focused()) && (await p.locator('#nl-blocks li:first-child input[name$=_title]').inputValue()) === '', await focused());
    await saveIt();

    // M3: a field that can't be used, out of sight.
    const size = p.locator('#nl-blocks li:first-child input[name$=_size]');
    await size.evaluate((el) => { el.value = '999'; el.dispatchEvent(new Event('input', { bubbles: true })); el.closest('details').open = false; });
    await p.click('[role=tab][data-tab=Send]');
    await p.click('[data-save]');
    check('a wrong size in a closed part is shown, focused and explained', await size.isVisible() && /_size$/.test(await focused()) && /size is a whole number from 13 to 60/.test(await p.textContent('.nl-problem')) && await size.getAttribute('aria-invalid') === 'true' && /Not saved/.test(await p.textContent('[data-status]')), await p.textContent('[data-status]'));
    await p.locator('#nl-blocks li:last-child button[value^="up:"]').click();
    check('the block buttons say it too', /Not changed/.test(await p.textContent('[data-status]')) && /_size$/.test(await focused()));
    await size.fill('20');
    check('the words go once it is right', await p.locator('.nl-problem').count() === 0 && await size.getAttribute('aria-invalid') === null);
    await p.fill('#nl-name', '');
    await p.click('[role=tab][data-tab=Design]');
    await p.click('[data-save]');
    check('a missing name opens its part', await p.isVisible('#nl-name') && await focused() === 'name' && /Give the edition a name/.test(await p.textContent('.nl-problem')));
    await p.click('[role=tab][data-tab=Add]');
    const count = await p.locator('#nl-blocks > li').count();
    await p.click('button[value="add:divider"]');
    check('but blocks can still be added', await p.locator('#nl-blocks > li').count() === count + 1);
    await p.click('[role=tab][data-tab=Send]');
    await p.fill('#nl-name', 'Under way');
    check('it saves again', await saveIt());

    // M4: two quick saves, and an answer that never came.
    let slow = true, sent = 0;
    await p.route(`**/api/admin/newsletters/${f.id}/save`, async (route) => {
      sent++;
      const answer = await route.fetch();
      if (slow) await sleep(500);
      if (slow === 'lost') { slow = false; await route.abort(); } else await route.fulfill({ response: answer });
    });
    const v = row(f.id).version;
    await p.fill('#nl-subject', 'First');
    await p.click('[data-save]');
    await p.fill('#nl-subject', 'Second');
    await p.click('[data-save]'); await p.click('[data-save]'); await p.click('[data-save]');
    check('quick saves follow one another', await until(p, async () => row(f.id).subject === 'Second' && (await p.textContent('[data-status]')) === 'Saved.') && row(f.id).version === v + 2 && sent === 2, `${sent} ${row(f.id).version - v} ${await p.textContent('[data-status]')}`);
    slow = 'lost';
    await p.fill('#nl-subject', 'The answer was lost');
    await p.click('[data-save]');
    check('a lost answer says so', await until(p, async () => /Could not save/.test(await p.textContent('[data-status]'))) && row(f.id).subject === 'The answer was lost');
    await p.fill('#nl-subject', 'And more was typed');
    check('and the next save goes through', await saveIt() && row(f.id).subject === 'And more was typed', await p.textContent('[data-status]'));
    await p.unroute(`**/api/admin/newsletters/${f.id}/save`);

    // M8: the search reaches every story.
    for (let i = 0; i < 45; i++) story(`synthetic-shelf-${i}`, `Made-up shelf ${i}`, { photo: null, date: '2027-01-01' });
    story('synthetic-hidden-gem', 'A made-up old lantern walk', { date: '2019-01-01' });
    await go();
    await p.click('[role=tab][data-tab=Add]');
    check('an old story is not in the first list', await p.locator('[data-story="synthetic-hidden-gem"]').count() === 0 && /^Showing 40 of \d+ stories/.test(await p.textContent('#nl-count')));
    await p.fill('#nl-find', 'old lantern');
    check('typing finds it', await until(p, async () => (await p.locator('[data-story]').count()) === 1 && await p.locator('[data-story="synthetic-hidden-gem"]').count() === 1), await p.textContent('#nl-count'));
    await p.click('button[value="add-story:synthetic-hidden-gem"]');
    check('and it can be added', await until(p, async () => (await p.locator('#nl-blocks > li:last-child .nl-thumb').count()) === 1) && /Added/.test(await p.textContent('[data-story="synthetic-hidden-gem"] button')));
    await p.fill('#nl-find', 'shelf');
    await until(p, async () => (await p.locator('[data-story]').count()) === 40);
    await p.click('[data-more]');
    check('“More stories” lists the rest', await until(p, async () => (await p.locator('[data-story]').count()) === 45) && await p.isHidden('[data-more]') && await p.textContent('#nl-count') === 'Showing 45 of 45 stories that match.', await p.textContent('#nl-count'));
    check('the search is not a change to save', await saveIt() && !(await p.evaluate(() => { const ev = new Event('beforeunload', { cancelable: true }); dispatchEvent(ev); return ev.defaultPrevented; })));
    run("UPDATE stories SET status = 'unpublished', rev = rev + 1 WHERE slug LIKE 'synthetic-shelf-%'");

    // M1: photos kept as they came get proper copies when the edition is opened.
    const jpeg = Buffer.from(await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 800; c.height = 500; const g = c.getContext('2d'); g.fillStyle = '#2b6f6a'; g.fillRect(0, 0, 800, 500); g.fillStyle = '#f2b441'; g.fillRect(0, 0, 200, 500); return c.toDataURL('image/jpeg').split(',')[1]; }), 'base64');
    const tiff = Buffer.from([0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);
    const turned = Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, tiff.length + 2]), tiff, jpeg.subarray(2)]);
    story('synthetic-turned', 'A made-up photo on its side', { photo: turned, ext: 'jpg' });
    story('synthetic-large', 'A made-up large photo', { photo: png(2000, 1200, '', 77) });
    const m = await create('editor', 'Large ones');
    await post('editor', m.id, 'add-story:synthetic-turned');
    await post('editor', m.id, 'add-story:synthetic-large');
    check('both wait for a proper copy', blocksOf(m.id).every((b) => b.pic.raw) && blocksOf(m.id)[1].pic.w === 2000, JSON.stringify(blocksOf(m.id).map((b) => b.pic)));
    await go(m.id);
    check('the checklist stops warning when they are ready', await until(p, async () => !/full-size original/.test(await p.textContent('#nl-checks')), 15000));
    await saveIt();
    const [a, b] = blocksOf(m.id).map((x) => x.pic);
    check('the turned photo stands upright and the large one is 1200 wide', !a.raw && a.w === 500 && a.h === 800 && !b.raw && b.w === 1200 && b.h === 720 && a.from === 'story:synthetic-turned:0', JSON.stringify([a, b]));
    await c2.close();
  }
  {
    // L10: only the reaches this permission has can be picked.
    const { context: c3, page: p } = await open('admin');
    await p.goto(`${BASE}/admin/editors`);
    const perm = p.locator('select[id^="x-perm-"]').first(), id = await perm.getAttribute('id');
    await perm.evaluate((el) => { el.value = 'newsletter.edit'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    const open_ = await p.$$eval(`#${id.replace('x-perm-', 'x-scope-')} option:not(:disabled)`, (o) => o.map((x) => x.value).filter(Boolean));
    check('extras: “sections” and “own” can’t be picked for newsletters', open_.length > 0 && open_.every((x) => ['all', 'group'].includes(x)), open_.join());
    await perm.evaluate((el) => { el.value = 'draft.view'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    check('and come back for another permission', await p.$$eval(`#${id.replace('x-perm-', 'x-scope-')} option:not(:disabled)`, (o) => o.map((x) => x.value)).then((x) => x.includes('sections')));
    await c3.close();
  }

  // Every look, both sizes, a long and a short story.
  section('the looks');
  await page.click('[role=tab][data-tab=Add]');
  for (const slug of ['synthetic-long', 'synthetic-short']) await page.click(`button[value="add-story:${slug}"]`);
  for (const t of ['quote', 'button', 'video', 'sponsor', 'social', 'divider', 'picture']) await page.click(`button[value="add:${t}"]`);
  const last = (type) => page.locator('#nl-blocks li', { has: page.locator(`legend:text-matches("${type}$")`) }).last();
  await last('Quote').locator('textarea').fill('We came for the supper and stayed for one another.');
  await last('Quote').locator('input[name$=_who]').fill('A made-up neighbor');
  await last('Button').locator('input[name$=_label]').fill('See the calendar');
  await last('Button').locator('input[name$=_url]').fill('https://example.invalid/calendar');
  await last('Video link').locator('input[name$=_url]').fill('https://youtu.be/madeup');
  await last('Sponsor').locator('input[name$=_label]').fill('Synthetic Bakery');
  await last('Sponsor').locator('input[name$=_url]').fill('https://example.invalid/bakery');
  await last('Social links').locator('input[name$=_ln0]').fill('Facebook');
  await last('Social links').locator('input[name$=_lu0]').fill('https://facebook.com/madeup');
  await page.locator('#nl-blocks li', { has: page.locator('legend:text-matches("Heading$")') }).first().locator('input[name$=_text]').fill('This week');
  for (const type of ['Video link', 'Sponsor', 'Picture']) {
    await last(type).locator('input[data-upload]').setInputFiles({ name: 'm.png', mimeType: 'image/png', buffer: png(type === 'Sponsor' ? 600 : 1400, type === 'Sponsor' ? 200 : 900, '', type.length * 9) });
    check(`${type}: the chosen file is made into a copy`, await until(page, async () => (await last(type).locator('.nl-thumb').count()) === 1));
  }
  await last('Picture').locator('input[name$=_alt]').fill('A made-up hillside');
  await page.click('[role=tab][data-tab=Send]');
  await page.fill('#nl-subject', 'Harvest supper and more');
  await page.fill('#nl-preview', 'Three things from the made-up week');
  await page.click('[role=tab][data-tab=Design]');
  check('every picture is ready', await until(page, async () => (await frameText(page)).includes('Synthetic Bakery')));
  await sleep(600);
  check('saves with everything', await save(), await page.textContent('[data-status]'));
  const kept = JSON.stringify(blocksOf(e.id).map((b) => [b.type, b.title, b.text, b.label, b.url, b.pic?.file]));
  for (const look of D.LOOKS) {
    await page.click(`button[value="look:${look.key}"]`);
    await sleep(500);
    check(`look ${look.key}: pressed`, await page.getAttribute(`button[value="look:${look.key}"]`, 'aria-pressed') === 'true' && await page.locator('[data-look][aria-pressed=true]').count() === 1);
    await save();
    const html = (await get(`/api/admin/newsletters/${e.id}/export?as=html`, 'editor')).text;
    validEmail(`saved ${look.key}`, html);
    check(`look ${look.key}: words and pictures stay`, JSON.stringify(blocksOf(e.id).map((b) => [b.type, b.title, b.text, b.label, b.url, b.pic?.file])) === kept);
    check(`saved ${look.key}: under 100 KB`, Buffer.byteLength(html) < 100 * 1024);
    for (const [label, width] of [['computer', 700], ['phone', 375]]) {
      const view = await browser.newPage({ viewport: { width, height: 900 } });
      await view.setContent(html, { waitUntil: 'networkidle' });
      if (SHOTS) await view.screenshot({ path: path.join(SHOTS, `email-${look.key}-${label}.png`), fullPage: true });
      if (label === 'phone') {
        check(`look ${look.key}: nothing runs off a phone`, await view.evaluate(() => document.documentElement.scrollWidth <= 376), String(await view.evaluate(() => document.documentElement.scrollWidth)));
        // A photo stacked with its words keeps some air to them (a floated table lets the next part slide up against it).
        const tight = await view.$$eval('td.side', (tds) => tds.flatMap((td) => {
          const pic = (td.querySelector('table') ?? td.querySelector('img')).getBoundingClientRect();
          return [...td.parentElement.children].filter((c) => c !== td && c.classList.contains('stack')).flatMap((c) => [...c.querySelectorAll('a')].map((a) => {
            const r = a.getBoundingClientRect();
            return Math.round(r.top >= pic.top ? r.top - pic.bottom : pic.top - r.bottom);
          }));
        }).filter((gap) => gap < 10));
        check(`look ${look.key}: words keep their distance from a photo on a phone`, tight.length === 0, tight.join());
      }
      await view.close();
    }
  }
  await page.selectOption('#s_shape', 'square');
  check('a photo shape recuts the copies', await until(page, async () => { await save(); const b = blocksOf(e.id).find((x) => x.type === 'picture'); return b.pic.w === b.pic.h && b.pic.file !== b.pic.full; }, 12000));

  // Widths, targets, dark, reduced motion, axe.
  section('widths and axe');
  for (const width of [360, 390, 768, 1280]) {
    const { context, page: p } = await open('editor', { width, height: 900, reducedMotion: 'reduce' });
    await p.goto(`${BASE}/admin/newsletters/${e.id}`);
    await ready(p);
    await sleep(400);
    check(`${width}: no sideways scroll`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(await p.evaluate(() => document.documentElement.scrollWidth)));
    const small = await p.$$eval('.nl-page button, .nl-page a, .nl-page select, .nl-page input:not([type=hidden]):not([type=checkbox]), .nl-page summary', (els) => els.filter((el) => { const b = el.getBoundingClientRect(); return b.width > 2 && b.height > 2 && (b.height < 43.5) && !el.classList.contains('nl-sr') && !el.closest('li p, .nl-check-list li, .nl-hint, .admin-eyebrow, .admin-error'); }).map((el) => `${el.tagName} ${el.textContent.trim().slice(0, 30)} ${Math.round(el.getBoundingClientRect().height)}`));
    check(`${width}: targets are 44px`, small.length === 0, small.slice(0, 5).join('; '));
    await shot(p, `builder-${width}`, { fullPage: width < 800 });
    if (width === 390 || width === 1280) await axeCheck(p, `the builder at ${width}`);
    for (const tab of ['Design', 'Send']) { await p.click(`[role=tab][data-tab=${tab}]`); await shot(p, `builder-${width}-${tab.toLowerCase()}`); if (width === 1280) await axeCheck(p, `the ${tab} tab`); }
    await p.goto(`${BASE}/admin/newsletters`);
    check(`${width}: the list has no sideways scroll`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (width === 390) { await axeCheck(p, 'the list'); await p.goto(`${BASE}/admin/newsletters/add?story=synthetic-short`); await axeCheck(p, 'Copy to newsletter'); await shot(p, 'copy-390'); }
    await context.close();
  }
  {
    run("UPDATE users SET new_dashboard = 1, color_scheme = 'dark' WHERE id = ?", PEOPLE.editor.id);
    const { context, page: p } = await open('editor', { colorScheme: 'dark' });
    await p.goto(`${BASE}/admin/newsletters/${e.id}`);
    await ready(p);
    check('the builder is dark', await p.evaluate(() => getComputedStyle(document.documentElement).colorScheme) === 'dark');
    await axeCheck(p, 'the builder in dark mode');
    await shot(p, 'builder-dark');
    // A problem's words, which only show when something is wrong.
    await p.click('[role=tab][data-tab=Send]');
    await p.fill('#nl-name', '');
    await p.click('[data-save]');
    await axeCheck(p, 'the Send tab in dark mode with a problem shown');
    await p.click('[role=tab][data-tab=Design]');
    await axeCheck(p, 'the Design tab in dark mode');
    run("UPDATE users SET new_dashboard = 0, color_scheme = 'device' WHERE id = ?", PEOPLE.editor.id);
    await context.close();
  }
  {
    const { context, page: p } = await open('editor', { width: 390, javaScriptEnabled: false });
    await p.goto(`${BASE}/admin/newsletters/${e.id}`);
    check('no JS: all three parts are on the page', await p.isVisible('#s_style') && await p.isVisible('#nl-subject') && await p.isVisible('button[value="add:text"]'));
    await shot(p, 'builder-390-nojs', { fullPage: true });
    await context.close();
  }
  // Long words and pasted links, in every look: the email never gets wider than the window, and ordinary words stay whole.
  {
    const LINK = 'https://docs.example.invalid/forms/d/e/1FAIpQLSdMadeUpMadeUpMadeUpMadeUpMadeUpMadeUpMadeUpMadeUp12345/viewform?usp=sf_link_made_up';
    const cases = {
      'an ordinary edition': [null, null],
      'a pasted link': ['Sign up for the made-up picnic', `Sign up here: ${LINK} before Friday, or write to communications.office@longname.example.invalid today.`],
      'long words': ['Communications team news', 'Intergenerational responsibilities at the made-up school.'],
      'a longer word': ['Intergenerational responsibilities', 'Short.'],
      'words joined by slashes': ['Kansas City/Saint Louis/Independence area news', 'Short.'],
      'a title without spaces': ['虛構的社區花園在漫長的雨季週末之後重新開放歡迎大家', '虛構的摘要。'],
      'a Thai title': ['สวนชุมชนสมมติเปิดอีกครั้งหลังฝนตกยาวนาน', 'สรุปสมมติ'],
      'a very long word': ['Donaudampfschifffahrtsgesellschaft', 'Short.'],
    };
    const view = await browser.newPage();
    for (const look of D.LOOKS) for (const [name, [title, dek]] of Object.entries(cases)) {
      const data = sampleData(look.key), ctx = calmContext();
      if (title) {
        for (const k of Object.keys(ctx.stories)) ctx.stories[k] = { ...ctx.stories[k], title, summary: dek };
        data.blocks = data.blocks.map((b) => (['heading', 'quote'].includes(b.type) ? { ...b, text: title } : b.type === 'text' ? { ...b, text: `See ${LINK} please.` } : b));
      }
      const html = E.emailHtml({ subject: 'x', preview: 'y', data }, ctx);
      const wide = [], split = [];
      for (const width of [320, 390, 600]) {
        await view.setViewportSize({ width, height: 900 });
        await view.setContent(html);
        const w = await view.evaluate(() => document.documentElement.scrollWidth);
        if (w > width) wide.push(`${width}: ${w}`);
        split.push(...await view.evaluate((at) => {
          const out = [], walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let n; (n = walk.nextNode());) for (const m of n.data.matchAll(/[A-Za-z’]{2,}/g)) {
            if (/https?:|@/.test(n.data.slice(0, m.index + 60).split(/\s/).find((x, i, all) => all.slice(0, i + 1).join(' ').length >= m.index + 1) ?? '')) continue;
            const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length);
            if (new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1) out.push(`${at}: ${m[0]}`);
          }
          return out;
        }, width));
      }
      if (title) {
        const small = await view.evaluate((t) => [...document.querySelectorAll('h2')].filter((h) => h.textContent.trim() === t).map((h) => parseFloat(getComputedStyle(h).fontSize)).filter((x) => x < 19), title);
        check(`${look.key}, ${name}: titles stay larger than the words under them`, small.length === 0, small.join());
      }
      check(`${look.key}, ${name}: no wider than the window`, wide.length === 0, wide.join());
      if (name !== 'a very long word' && name !== 'a pasted link') check(`${look.key}, ${name}: no word is broken in two`, split.filter((x) => !(/^320/.test(x) && x.length > 5 + 12)).length === 0, [...new Set(split)].slice(0, 8).join());
    }
    // A sponsor's narrow picture stands in the middle of its box.
    await view.setViewportSize({ width: 600, height: 900 });
    for (const look of D.LOOKS) {
      const data = { ...sampleData(look.key), blocks: [{ ...D.newBlock('sponsor', 1), label: 'Synthetic Bakery', pic: { ...D.NO_PIC, file: `${'a'.repeat(64)}.png`, full: `${'a'.repeat(64)}.png`, w: 600, h: 200, alt: 'A made-up sign' } }] };
      await view.setContent(E.emailHtml({ subject: 'x', preview: 'y', data }, calmContext()));
      const off = await view.$eval('td img', (img) => { const a = img.getBoundingClientRect(); let p = img.closest('td'); while (!/border:/.test(p.getAttribute('style') ?? '') || p.getBoundingClientRect().width < 400) p = p.parentElement.closest('td'); const b = p.getBoundingClientRect(); return Math.abs((a.left + a.right) / 2 - (b.left + b.right) / 2); });
      check(`${look.key}: the sponsor’s picture is centered`, off <= 3, String(off));
    }
    await view.close();
  }
  // Two photos on their way: one Save waits for both.
  {
    const s2 = await create('editor', 'One save');
    const { context, page: p } = await open('editor');
    await p.route('**/api/admin/newsletters/pictures', async (route) => { await sleep(500); await route.continue(); });
    await p.goto(`${BASE}/admin/newsletters/${s2.id}`);
    await ready(p);
    // Both are in the list before the first is added, so the second is pressed while the first photo is still being made.
    story('synthetic-second-webp', 'Another made-up harvest', { photo: png(1700, 900, '', 91), date: '2026-12-02' });
    await sleep(1200);
    await p.fill('#nl-find', 'harvest');
    await p.click('[data-find]');
    await p.waitForSelector('[data-story="synthetic-second-webp"]');
    await p.click('button[value="add-story:synthetic-bigwebp"]');
    await p.click('button[value="add-story:synthetic-second-webp"]');
    await p.click('[data-save]');
    check('one Save waits for every picture', await until(p, async () => (await p.textContent('[data-status]')) === 'Saved.') && blocksOf(s2.id).length === 2 && blocksOf(s2.id).every((b) => b.pic.file), `${await p.textContent('[data-status]')} ${JSON.stringify(blocksOf(s2.id).map((b) => !!b.pic.file))}`);
    await context.close();
  }
  // Removing a story from a finished edition: "Take down" is there as soon as it is saved. A photo that hangs doesn't hold the words.
  {
    const k = await create('editor', 'Finished');
    await post('editor', k.id, 'add-story:synthetic-second-webp');
    await post('editor', k.id, 'done');
    const { context, page: p } = await open('editor');
    await p.goto(`${BASE}/admin/newsletters/${k.id}`);
    await ready(p);
    await p.click(`button[value="remove:${blocksOf(k.id)[0].id}"]`);
    unpublish('synthetic-second-webp');
    await p.click('[data-save]');
    await until(p, async () => (await p.textContent('[data-status]')) === 'Saved.');
    run("UPDATE stories SET status = 'live', rev = rev + 1 WHERE slug = 'synthetic-second-webp'");
    await p.click('[role=tab][data-tab=Send]');
    check('Take down appears without a reload', await p.isVisible('#nl-kept-list a'));
    check('and names an unpublished story by its title', (await p.textContent('#nl-kept-list')).includes('Another made-up harvest'));
    await p.click('#nl-kept-list a');
    await p.waitForSelector('#nl-takedown');
    await axeCheck(p, 'the take-down question');
    await shot(p, 'take-down');
    await p.click('#nl-takedown button');
    check('and works', await until(p, async () => /The photo was taken down/.test(await p.textContent('body'))));
    await p.route('**/api/admin/newsletters/pictures', () => {});
    await p.click('[role=tab][data-tab=Add]');
    await p.fill('#nl-find', 'harvest');
    await p.click('[data-find]');
    await p.waitForSelector('button[value="add-story:synthetic-second-webp"]');
    await p.click('button[value="add-story:synthetic-second-webp"]');
    await p.click('[data-save]');
    check('a photo that hangs holds the words 15 seconds at most', await until(p, async () => /still being prepared/.test(await p.textContent('[data-status]')), 20_000) && blocksOf(k.id).length === 1);
    p.on('dialog', (d) => d.accept());
    await context.close();
  }
  check('no errors in the browser', errors.length === 0, errors.join(' | ').slice(0, 600));
  await c1.close();
}

try {
  if (ONLY.includes('rules')) rules();
  if (ONLY.includes('old')) await oldRelease();
  if (ONLY.includes('server')) await serverChecks();
  if (ONLY.includes('browser')) await browserChecks();
} finally {
  await browser?.close();
  await stop();
  if (fails && process.env.VERBOSE) console.log(logs.join('').slice(-3000));
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
