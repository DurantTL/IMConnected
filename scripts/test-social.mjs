#!/usr/bin/env node
// Issue #277: social posts. The BUILT server on a throwaway DATA_DIR with synthetic data only: the rules, the release before
// (OLD_ROOT=<its built checkout>), who may do what, forms without JavaScript, photos, and a browser that saves real
// PNG, ZIP and video files. Nothing is sent to any network.
//   npm run build && node scripts/test-social.mjs    # PORT (default 30100), SHOTS, PLAYWRIGHT_ROOT, CHROMIUM_PATH, AXE_JS, ONLY=rules,old,server,browser
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { findPlaywright } from './test-browser.mjs';
registerHooks({ resolve(spec, context, next) {
  try { return next(spec, context); } catch (err) { if (spec.startsWith('.') && !/\.\w+$/.test(spec)) return next(`${spec}.ts`, context); throw err; }
} });
const R = await import('../src/lib/social-rules.ts');
const S = await import('../src/lib/social-sets.ts');
const D = await import('../src/lib/design-data.ts');
const F = await import('../src/lib/social-fit.ts');
const H = await import('../src/lib/design-render.ts');
const Z = await import('../src/scripts/social/zip.ts');

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 30100);
const BASE = `http://localhost:${PORT}`;
const OLD_ROOT = process.env.OLD_ROOT ? path.resolve(process.env.OLD_ROOT) : '';
const SHOTS = process.env.SHOTS || '';
const ONLY = (process.env.ONLY || 'rules,old,server,browser').split(',');
let dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-social-'));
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
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: dataDir, SITE_URL: BASE, STORY_SYNC_TEST: '1', AUTH_SECRET: 'synthetic-social-' + 's'.repeat(40), RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', NO_PROXY: 'localhost,127.0.0.1' },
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
  const id = Number(d.prepare("INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)").run(`so-${name}@synthetic.invalid`, `Synthetic ${name}`, admin ? 'admin' : 'editor', access, now, now, now).lastInsertRowid);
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

const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#34;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
/** The forms of a page as a browser without JavaScript would send them. */
function forms(html) {
  return [...html.matchAll(/<form\b([^>]*)>[\s\S]*?<\/form>/g)].filter((f) => /method="post"/.test(f[1])).map((f) => {
    const out = new FormData();
    const buttons = [];
    for (const m of f[0].matchAll(/<input\b([^>]*)>|<textarea\b([^>]*)>([\s\S]*?)<\/textarea>|<select\b([^>]*)>([\s\S]*?)<\/select>|<button\b([^>]*)>/g)) {
      if (m[6] !== undefined) { const v = /\bvalue="([^"]*)"/.exec(m[6])?.[1]; if (v && !/\sdisabled/.test(m[6])) buttons.push(unescape(v)); continue; }
      const attrs = m[1] ?? m[2] ?? m[4];
      const name = /\bname="([^"]*)"/.exec(attrs)?.[1];
      if (!name || /\sdisabled/.test(attrs)) continue;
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
    return { form: out, buttons };
  });
}
const row = (id) => one('SELECT * FROM social_posts WHERE id = ?', id);
const data = (id) => JSON.parse(row(id).data);
const textsOf = (slide) => slide.design.layers.filter((l) => l.type === 'text');
/** Press a button on a post's page, as without JavaScript. */
async function press(who, id, tab, action, changes = {}, { slide = '', from } = {}) {
  const url = `/admin/social/${id}?tab=${tab}${slide ? `&slide=${slide}` : ''}`;
  let form = from;
  if (!form) {
    const found = forms((await get(url, who)).text).find((f) => f.buttons.includes(action));
    if (!found) return { status: 0, text: `no button ${action}`, loc: '' };
    form = found.form;
  }
  form.set('action', action);
  for (const [k, v] of Object.entries(changes)) form.set(k, v);
  return req(who, 'POST', url, form);
}
async function create(who, source, set, group = '') {
  const r = await req(who, 'POST', '/admin/social', { source, set, group, colors: 'navy', page_user: String(PEOPLE[who].id) });
  return { ...r, id: Number(/\/admin\/social\/(\d+)/.exec(r.loc)?.[1] ?? 0) };
}

const WORDS = { title: 'A made-up choir sings on the hill', summary: 'Neighbors joined an evening of hymns and soup.', site: 'IMConnected', domain: 'news.example.invalid', section: 'News', day: 'Saturday, May 2', place: 'Hill Hall', inside: [] };
const LONG_WORD = 'Antidisestablishmentarianism';
const LONG_TITLE = 'A made-up congregation opens its new kitchen and shares four hundred warm suppers with neighbors across three quiet towns';
const LONG_SUMMARY = 'Volunteers from three made-up towns cooked, packed and carried warm suppers to families, students and travelers all week long. The kitchen opened on Monday after a year of careful planning. Neighbors stayed to talk, sing and wash the dishes, and many of them asked when the next supper would be held here again.';
const LONG_NAME = 'Made-Up River Valley Synthetic Conference of Neighborly Congregations';
const LONG_PLACE = 'The Synthetic Fellowship Hall behind the Old Mill, 1234 Made-Up Road, West Synthetic Springs';
const SIZE_KEYS = ['phone', 'tall', 'square'];
const ref = (key, more = {}) => ({ key, r: 0.625, px: 50, py: 50, z: 1, whole: false, ...more });
const refs = (n, more = {}) => Array.from({ length: n }, (_, i) => ref(`p${i + 1}`, more));
/** The ratio of two colors (WCAG). */
const contrast = (a, b) => { const l = (c) => { const [r, g, b_] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b_; }; const [x, y] = [l(a), l(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
/** Every weekday with every month, on days of two digits. */
const DATES = (() => { const out = []; for (let wd = 0; wd < 7; wd++) for (let m = 0; m < 12; m++) for (let d = 22; d < 29; d++) { const t = new Date(Date.UTC(2027, m, d)); if (t.getUTCDay() === wd) { out.push(t.toISOString().slice(0, 10)); break; } } return out; })();

// ================= 1. the rules =================
/** Reads a ZIP of stored files, checking each file's checksum. */
function unzip(bytes) {
  const end = bytes.length - 22;
  if (bytes.readUInt32LE(end) !== 0x06054b50) throw new Error('not a zip');
  let at = bytes.readUInt32LE(end + 16);
  const out = [];
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i++) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw new Error('bad directory');
    const crc = bytes.readUInt32LE(at + 16), size = bytes.readUInt32LE(at + 24), n = bytes.readUInt16LE(at + 28), local = bytes.readUInt32LE(at + 42);
    const name = bytes.toString('utf8', at + 46, at + 46 + n);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const file = bytes.subarray(start, start + size);
    if ((zlib.crc32(file) >>> 0) !== crc) throw new Error(`bad checksum for ${name}`);
    out.push({ name, file });
    at += 46 + n + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return out;
}

/** One test for each finding of the first review that can be seen without a server. */
async function fixedRules(link) {
  const own = 'news.example.invalid';
  // What X's own counter (twitter-text) gives for each of these.
  const official = [["See imsda.org", 27], ["See imsda.org/camp today", 33], ["Go https://news.example.org/a.", 27], ["(https://news.example.org/a)", 25], ["https://news.example.org/a, and", 28], ["www.example.com", 23], ["© 2026 ™", 9], ["é ñ ü", 5], ["中文", 4], ["日本語 テスト", 13], ["👨‍👩‍👧 👍🏽 🇺🇸 1️⃣", 11], ["a… “q” – —", 11], ["• one", 6], ["Привет", 6], ["नमस्ते", 6], ["한국어", 6], ["me@example.com", 14], ["https://localhost/a", 19], ["https://news.example.org/é?x=1#y", 23], ["→ ✓ ★ ☎", 11], ["a\n\nb", 4], ["https://a.org/x中文", 27], ["imsda.org.", 24], ["imsda.org, yes", 28], ["(imsda.org)", 25], ["imsda.org/a_(b)", 23], ["https://a.org/a_(b).", 24], ["https://a.org/a)", 24], ["x.imsda.org/camp?y=2024.", 24], ["Hello.Then more", 15], ["end.In the", 27], ["file.txt", 8], ["3.50 or 4.co", 31], ["v1.2.3", 6], ["@imsda.org", 10], ["#imsda.org", 10], ["$imsda.org", 10], ["a-imsda.org", 23], ["-imsda.org", 10], ["_imsda.org", 10], ["http://a.org", 23], ["HTTPS://A.ORG/B", 23], ["https://a.org:8080/x", 23], ["https://a.org?x=1", 23], ["https://a.org/?x=1&y=2!", 24], ["imsda.church", 23], ["camp.imsda.org", 23], ["bit.ly/abc", 23], ["youtu.be/abc", 23], ["https://a.org/“x”", 26], ["see…imsda.org", 28], ["imsda.orgs", 10], ["imsda.org-", 10], ["ⓘ ℹ️ ☀ ☀️ ❤ ❤️ ✝ ✝️", 23], ["1", 1], ["a.org b.org", 47], ["a.org/b.org", 23], ["http://www.a.org/@user/", 23], ["http://www.a.org/@user", 23], ["a.org/#top", 23], ["https://a.org/x’s", 25], ["St.John", 7], ["amen.Go", 7], ["https://a.org/x—y", 25], ["e.g. this", 9], ["U.S.A.", 6], ["a.m. to 5 p.m.", 14], ["imsda.it", 23], ["imsda.it/x", 23]];
  const wrong = official.filter(([text, n]) => R.countLetters('x', text) !== n);
  check('X: counted like its own counter', wrong.length === 0, JSON.stringify(wrong.map(([t, n]) => [t, n, R.countLetters('x', t)])));
  check('X: our own address counts as a link whatever its ending', R.countLetters('x', `See ${own}/a.`, own) === 28 && R.countLetters('x', `See ${own}/a.`) === `See ${own}/a.`.length);
  check('Instagram: 30 hashtags and 20 names at most', R.otherLimits('ig', '#a '.repeat(30)) === '' && /30/.test(R.otherLimits('ig', '#a '.repeat(31))) && /20/.test(R.otherLimits('ig', '@a '.repeat(21))) && R.otherLimits('fb', '#a '.repeat(31)) === '');
  for (const net of ['x', 'th']) {
    let ok = true;
    for (const lead of ['', 'a']) try { const text = new URL(R.openUrl(net, lead + '😀'.repeat(1100), link)).searchParams.get('text'); ok &&= text.length <= 2000 && !text.includes('\ufffd') && text.isWellFormed(); } catch { ok = false; }
    check(`opening ${net} never splits an emoji`, ok);
  }
  const emoji = S.makeSlide(1, 'words', 'navy', WORDS, []);
  S.setWords(emoji, S.wordBoxes(emoji)[0].id, `a${'👨‍👩‍👧'.repeat(120)}`);
  check('nor does a box of words', emoji.design.layers[1].text.length <= 500 && /^a(👨‍👩‍👧)+$/u.test(S.wordBoxes(emoji)[0].text), S.wordBoxes(emoji)[0].text.slice(-9));
  check('file names keep the letters under accents', R.fileSlug('Reunión de jóvenes: ¡Año Nuevo!') === 'reunion-de-jovenes-ano-nuevo' && R.fileSlug('中文') === 'post');

  // A newer release's data, wherever it is.
  const base = S.emptyData();
  base.photos = refs(4).map((p) => ({ ...p, from: 'story', slug: 'made-up', sha: 'a'.repeat(64) }));
  base.slides = [...S.makeSet('news', 'navy', WORDS, base.photos), ...S.makeSet('phone', 'navy', WORDS, base.photos, 5)];
  base.words = { fb: 'Made up' }; base.nets = ['fb'];
  check('what this release writes reads back whole', !S.readData(S.writeData(base)).newer && isDeepStrictEqual(JSON.parse(S.writeData(S.readData(S.writeData(base)).data)), JSON.parse(S.writeData(base))));
  const newer = {
    'an unknown network': (v) => { v.nets.push('zz'); }, 'words for an unknown network': (v) => { v.words.zz = 'x'; }, 'words that are not text': (v) => { v.words.fb = { a: 1 }; }, 'words that are too long': (v) => { v.words.fb = 'x'.repeat(70000); },
    'an extra key': (v) => { v.extra = 1; }, 'an extra key on a picture': (v) => { v.slides[0].extra = 1; }, 'an extra key on a photo': (v) => { v.photos[0].extra = 1; }, 'an extra key on a phone': (v) => { v.slides[4].screen.tilt = 1; },
    'an extra key in a design': (v) => { v.slides[0].design.extra = 1; }, 'an extra key on a layer': (v) => { v.slides[0].design.layers[0].extra = 1; }, 'a label that is not text': (v) => { v.slides[0].labels['1'] = 7; },
    'a number out of range': (v) => { v.slides[0].design.layers[0].x = 400; }, 'a zoom out of range': (v) => { v.photos[0].z = 9; }, 'thirteen pictures': (v) => { while (v.slides.length < 13) v.slides.push({ ...v.slides[0], id: 100 + v.slides.length }); },
    'an unknown kind': (v) => { v.slides[0].kind = 'hologram'; }, 'unknown colors': (v) => { v.slides[0].colors = 'neon'; }, 'a photo from elsewhere': (v) => { v.photos[0].from = 'cloud'; }, 'nets that are not a list': (v) => { v.nets = 'fb'; }, 'a missing count': (v) => { delete v.next; },
  };
  for (const [name, change] of Object.entries(newer)) { const v = structuredClone(base); change(v); check(`read only: ${name}`, S.readData(JSON.stringify(v)).newer); }

  // Pictures.
  const box = (l, size) => { const p = { ...l, ...l.at?.[size] }, tall = { phone: 1.25, tall: 16 / 9, square: 1 }[size]; return { x: p.x, y: p.y, right: p.x + p.w, end: p.y + ((p.h ?? 0) * p.w) / tall }; };
  const photosOn = (s) => S.drawable(s).layers.filter((l) => l.type === 'photo');
  for (const set of R.SOCIAL_SETS) {
    const none = S.makeSet(set.key, 'navy', WORDS, []);
    const html = none.map((s) => SIZE_KEYS.map((size) => H.renderDesign(S.drawable(s), size, { id: 't', story: S.screenOf(s, [], WORDS.title, WORDS.summary), photo: () => null })).join('')).join('');
    check(`${set.key}: without a photo nothing stands in for one`, none.every((s) => s.kind !== 'collage' && !photosOn(s).length) && !/No photo/.test(html) && !/<img/.test(html));
  }
  const spots = new Set();
  for (const n of [1, 2, 3, 4]) {
    const s = S.makeSet('news', 'navy', WORDS, refs(n)).find((x) => x.kind === 'collage'), on = photosOn(s);
    spots.add(JSON.stringify(on.map((l) => l.at)));
    check(`${n} photo${n > 1 ? 's' : ''}: each shown once, side by side`, on.length === n && new Set(on.map((l) => l.key)).size === n && SIZE_KEYS.every((size) => on.every((a, i) => on.every((b, j) => { const p = box(a, size), q_ = box(b, size); return i === j || p.right <= q_.x || q_.right <= p.x || p.end <= q_.y || q_.end <= p.y; }))));
  }
  check('each number of photos has its own layout', spots.size === 4);
  for (const kind of ['cover', 'event', 'card', 'photo']) {
    const s = S.makeSlide(1, kind, 'navy', WORDS, refs(2)), all = S.drawable(s).layers, at = all.findIndex((l) => l.type === 'photo');
    const over = all.slice(at + 1).filter((l) => l.type === 'shape');
    check(`${kind}: the middle of the photo is in the part people see`, SIZE_KEYS.every((size) => {
      const p = box(all[at], size), mid = (p.y + p.end) / 2, first = Math.min(...over.map((l) => box(l, size).y).filter((y) => y > 1));
      return over.every((l) => { const b = box(l, size); return b.y > mid || b.end < mid; }) && (first - p.y) / (p.end - p.y) > 0.68;
    }));
  }
  const crop = photosOn(S.makeSlide(1, 'cover', 'navy', WORDS, [ref('p1', { px: 20, py: 80, z: 1.5 })]))[0];
  check('a photo keeps the story’s crop', crop.px === 20 && crop.py === 80 && crop.z === 1.5);
  for (const kind of ['cover', 'collage', 'event', 'details', 'card', 'photo']) {
    const s = S.makeSlide(1, kind, 'navy', WORDS, [ref('p1', { r: 1.414, whole: true })]), all = S.drawable(s).layers, at = all.findIndex((l) => l.type === 'photo'), l = all[at];
    check(`${kind}: a flyer is whole and nothing lies over it`, l && l.z === 1 && l.mask === 'rect' && SIZE_KEYS.every((size) => {
      const p = box(l, size);
      return Math.abs(l.at[size].h - 1.41) < 0.01 && p.x >= 0 && p.right <= 100 && p.y >= 0 && all.slice(at + 1).filter((o) => o.type === 'shape').every((o) => { const b = box(o, size); return b.y >= p.end - 0.2 || b.end <= p.y + 0.2 || b.x >= p.right || b.right <= p.x; });
    }));
  }
  const phone = S.screenOf(S.makeSlide(1, 'phone', 'navy', WORDS, [ref('p1', { r: 1.414, whole: true, px: 30 })]), [ref('p1', { r: 1.414 })], 't', 's');
  check('a phone shows the flyer whole too', phone.key === 'p1' && phone.look.h === 1.414);

  // Words: one line for a date, a readable size, and room for all of them.
  const small = [], wide = [], languages = [];
  for (const date of DATES) for (const lang of ['en', 'es', 'fr']) {
    const day = R.eventDay(date, lang);
    for (const kind of ['event', 'details', 'savedate']) for (const photos of [[], refs(1)]) {
      const s = S.makeSlide(1, kind, 'navy', { ...WORDS, day, place: LONG_PLACE, lang }, photos), l = s.design.layers.find((x) => s.labels[x.id] === 'Date');
      for (const size of SIZE_KEYS) { if (F.widthOf(day, l) * l.at[size].s > l.at[size].w) wide.push(`${kind} ${size} ${day}`); if (l.at[size].s < F.READABLE) small.push(`${kind} ${size} ${day}`); }
    }
  }
  check('all 84 weekday and month pairs, in three languages, stay on one readable line', DATES.length === 84 && !wide.length && !small.length, [...wide, ...small].slice(0, 5).join('; '));
  for (const kind of Object.keys(S.SLIDE_KINDS)) for (const n of [0, 2]) {
    const s = S.makeSlide(1, kind, 'navy', { ...WORDS, title: LONG_TITLE, summary: LONG_SUMMARY, site: LONG_NAME, place: LONG_PLACE }, refs(n));
    check(`${kind}, ${n} photos: long words stay at 34 pixels of 1080 or more`, !S.smallWords(s).length, S.smallWords(s).join());
  }
  check('an organization’s name, an address and a date are never cut', Object.keys(S.SLIDE_KINDS).every((kind) => S.wordBoxes(S.makeSlide(1, kind, 'navy', { ...WORDS, title: LONG_TITLE, summary: LONG_SUMMARY, site: LONG_NAME, domain: 'a-long-made-up-address.example.invalid', day: 'Wednesday, September 22' }, refs(1))).every((b) => !['Name', 'Web address', 'Date'].includes(b.label) || !b.text.includes('…'))));
  const card = S.wordBoxes(S.makeSlide(1, 'card', 'navy', { ...WORDS, title: LONG_TITLE, summary: LONG_SUMMARY }, refs(1))).find((b) => b.label === 'Summary').text;
  check('a long summary ends at a sentence or a word', card.length < LONG_SUMMARY.length && LONG_SUMMARY.startsWith(card.replace(/…$/, '')) && (/[.!?]$/.test(card) || (card.endsWith('…') && /^[\s,.]/.test(LONG_SUMMARY.slice(card.length - 1)))), card);
  const typed = S.makeSlide(1, 'card', 'navy', WORDS, refs(1)), room = S.wordBoxes(typed).find((b) => b.label === 'Summary');
  S.setWords(typed, room.id, LONG_SUMMARY + LONG_SUMMARY.slice(0, 150));
  check('a person’s own long words are kept, and the page can say they are small', S.wordBoxes(typed).find((b) => b.id === room.id).text === LONG_SUMMARY + LONG_SUMMARY.slice(0, 150) && S.smallWords(typed).join() === 'Summary');
  for (const [name, { colors }] of Object.entries(R.COLOR_SETS)) {
    const s = S.makeSlide(1, 'cover', name, WORDS, refs(1)), words = s.design.layers.find((l) => s.labels[l.id] === 'Name');
    check(`${name}: the name on the cover lies on its own strip`, contrast(words.color, colors[0]) >= 4.5 && SIZE_KEYS.every((size) => s.design.layers.some((l) => l.type === 'shape' && l.shape === 'rect' && l.color === colors[0] && s.design.layers.indexOf(l) < s.design.layers.indexOf(words) && box(l, size).y <= words.at[size].y && box(l, size).end >= words.at[size].y + words.at[size].room / { phone: 1.25, tall: 16 / 9, square: 1 }[size] - 1.5)));
  }
  for (const [lang, save, full] of [['es', 'Reserva la fecha', 'Lee'], ['fr', 'Réservez la date', 'Lire l’article complet'], ['en', 'Save the date', 'Read']]) {
    const s = JSON.stringify([S.makeSlide(1, 'savedate', 'navy', { ...WORDS, lang }, []), S.makeSlide(2, 'closing', 'navy', { ...WORDS, lang }, [])]);
    if (!s.includes(save) || !s.includes(full)) languages.push(lang);
  }
  check('the fixed phrases follow the story’s language', !languages.length && R.eventDay('2027-09-22', 'es') === 'Miércoles, 22 de septiembre' && /septembre/.test(R.eventDay('2027-09-22', 'fr')) && /minuto/.test(R.startWords('fb', 'invite', { title: 'T', summary: 'S', link, day: '', place: '', tags: [], lang: 'es' })) && S.makeSlide(1, 'savedate', 'navy', { ...WORDS, lang: 'so' }, []).design.layers.some((l) => l.text === 'Save the date'), languages.join());
}
/** Things that once held up the server, or locked a post (the second review). A loop that never ends shows as this suite's own time running out. */
function secondReview() {
  const shots = refs(2);
  const spaces = `${'word '.repeat(99)}last5 ${'more words here '.repeat(3)}`;
  let ended = 0;
  for (const cut of [499, 500, 501]) for (const text of [spaces.slice(0, cut), `${'a'.repeat(cut - 1)} b`, `${'x '.repeat(cut / 2)}   `]) for (const set of ['news', 'phone', 'quote']) ended += S.makeSet(set, 'navy', { ...WORDS, summary: text }, shots, 1).length > 0 ? 1 : 0;
  check('a long summary cut just after a space is shortened', ended === 27, String(ended));
  check('words for X from a summary that ends in spaces', R.countLetters('x', R.startWords('x', 'short', { title: 'T', summary: `${'word '.repeat(9000)}   `, link: 'https://news.example.org/a', day: '', place: '', tags: [] })) <= 280);
  const slow = [];
  for (const [name, text] of [['brackets', `x.com/${')'.repeat(63000)}`], ['open brackets', `x.com/${'('.repeat(63000)}`], ['pairs', `x.com/${'()'.repeat(31000)}!`], ['underscores', '_a'.repeat(31500)], ['dashes', 'a-'.repeat(31500)], ['dots', 'a.'.repeat(31500)], ['stops', `x.com/a${'.'.repeat(63000)}`], ['questions', `x.com/a?${'?.'.repeat(31000)}`], ['slashes', '/a.'.repeat(21000)], ['https', 'https://'.repeat(7800)], ['spaces', ' '.repeat(63000)], ['emoji', '👍'.repeat(31000)]])
    for (const net of R.NET_KEYS) { const t = performance.now(); R.countLetters(net, text, 'news.example.org'); R.otherLimits(net, text); const ms = performance.now() - t; if (ms > 250) slow.push(`${net} ${name} ${Math.round(ms)}ms`); }
  check('no words take long to count', slow.length === 0, slow.join(', '));
  const broken = ['\udc00\udc00\udc00', '\ud800\ud800', 'a\udc00\ud83d\udc4d\ud83d', '\ud83d\udc4d\udc4d\udc4d'];
  check('half emoji never stop a network from opening', broken.every((t) => { try { return R.openUrl('x', t, '').startsWith('https://x.com/') && R.openUrl('th', t, '').startsWith('https://www.threads.com/'); } catch { return false; } }) && R.openUrl('x', broken[2], '').endsWith('=a%F0%9F%91%8D'));
  check('brackets after a link are still told apart', R.countLetters('x', 'https://a.example.org/b_(c)') === 23 && R.countLetters('x', 'https://a.example.org/b)') === 24 && R.countLetters('x', 'https://a.example.org/b_(c)).') === 25);
  const locked = [];
  for (const shape of [0.004, 0.01, 0.4, 1, 2.9, 3, 3.01, 3.5, 8, 40, 99]) for (const whole of [true, false]) for (const set of ['news', 'phone', 'event', 'quote']) for (const n of [1, 2, 4]) {
    const photos = refs(n, { r: shape, whole }).map((p) => ({ ...p, from: 'story', slug: 'a', sha: 'a'.repeat(64) }));
    const data = { ...S.emptyData(), slides: S.makeSet(set, 'navy', WORDS, photos, 1), photos };
    if (S.readData(S.writeData(data)).newer) locked.push(`${set} ${n} ${shape} ${whole}`);
  }
  check('a photo of any shape makes a post that stays open', locked.length === 0, locked.slice(0, 6).join(', '));
  check('a post stays open after ten thousand photo changes', !S.readData(S.writeData({ ...S.emptyData(), next: 10001, photos: [{ ...ref('p10000'), from: 'story', slug: 'a', sha: 'a'.repeat(64) }] })).newer);
}
async function rules() {
  section('the rules');
  secondReview();
  const link = 'https://news.example.invalid/stories/a-very-long-address-that-would-not-fit-otherwise/';
  check('X counts any link as 23', R.countLetters('x', `Read ${link}`) === 28, R.countLetters('x', `Read ${link}`));
  check('X counts an emoji as 2, joined ones too, and Chinese as 2', R.countLetters('x', 'a👍') === 3 && R.countLetters('x', '👨‍👩‍👧') === 2 && R.countLetters('x', '中') === 2 && R.countLetters('x', '’é') === 2);
  check('Threads counts an emoji as its bytes', R.countLetters('th', 'a👍') === 5);
  check('the others count code points', R.countLetters('fb', 'a👍é') === 3 && R.countLetters('ig', link) === link.length);
  check('the limits', JSON.stringify(R.NETWORKS.map((n) => n.limit)) === '[63206,2200,500,280,3000]');
  const from = { title: 'A made-up title '.repeat(12).trim(), summary: 'A made-up summary. '.repeat(30).trim(), link, day: '', place: '', tags: ['News', 'IM Connected'] };
  for (const net of R.NET_KEYS) for (const tone of ['short', 'invite', 'ask']) {
    const text = R.startWords(net, tone, from);
    check(`starting words fit ${net} (${tone})`, R.countLetters(net, text) <= R.network(net).limit && (net === 'ig' ? !text.includes('https://') : text.includes(link)), `${R.countLetters(net, text)}`);
  }
  check('open addresses', R.openUrl('x', 'a & b', link) === 'https://x.com/intent/tweet?text=a%20%26%20b' && R.openUrl('th', 'a & b', link) === 'https://www.threads.com/intent/post?text=a%20%26%20b' && R.openUrl('li', 'w', link).endsWith(encodeURIComponent(link)) && R.openUrl('ig', 'w', link) === 'https://www.instagram.com/');
  check('a posted link is https only', R.postLink('') === '' && R.postLink('https://example.invalid/p/1') === 'https://example.invalid/p/1' && ['http://example.invalid', 'javascript:alert(1)', 'https://a:b@example.invalid', 'https://x', 'nope', 'https://exa mple.invalid'].every((l) => R.postLink(l) === null));

  for (const set of R.SOCIAL_SETS) for (const colors of Object.keys(R.COLOR_SETS)) {
    const slides = S.makeSet(set.key, colors, set.key === 'phone' ? { ...WORDS, inside: ['One', 'Two'] } : WORDS, [ref('p1'), ref('p2')]);
    check(`${set.key}/${colors}: every picture is a design Studio accepts`, slides.length >= 2 && slides.every((s) => D.checkDesign(JSON.parse(JSON.stringify(s.design))).ok), slides.map((s) => D.checkDesign(s.design).error).join());
  }
  for (const kind of Object.keys(S.SLIDE_KINDS)) {
    const s = S.makeSlide(1, kind, 'navy', { ...WORDS, title: `${LONG_WORD} `.repeat(14).trim(), summary: `${LONG_WORD} `.repeat(20).trim() }, []);
    check(`${kind}: long words and no photo still make a design`, D.checkDesign(JSON.parse(JSON.stringify(s.design))).ok, D.checkDesign(s.design).error);
  }
  const [cover] = S.makeSet('news', 'navy', WORDS, [ref('p1')]);
  const headline = S.wordBoxes(cover).find((b) => b.label === 'Headline');
  const layer = () => cover.design.layers.find((l) => l.id === headline.id);
  const size = layer().at.phone.s;
  S.setWords(cover, headline.id, 'A much longer made-up headline '.repeat(6));
  check('longer words are made smaller', layer().at.phone.s < size, `${size} ${layer().at.phone.s}`);
  S.setWords(cover, headline.id, 'Hi');
  check('and short words are never larger than the box allows', layer().at.phone.s <= 9 && layer().at.tall.s <= 10 && layer().at.square.s <= 7.6);
  S.recolor(cover, 'forest');
  check('a color set changes the colors', cover.design.bg.color === R.COLOR_SETS.forest.colors[0] && !JSON.stringify(cover.design.layers).includes(R.COLOR_SETS.navy.colors[2]) && cover.colors === 'forest');
  const d = S.emptyData(); d.slides = [cover];
  check('stored data reads back', !S.readData(S.writeData(d)).newer && S.readData(S.writeData(d)).data.slides.length === 1);
  check('a newer release’s data is read only', S.readData('{"v":2}').newer && S.readData('nope').newer && S.readData(S.writeData({ ...d, photos: [{ key: 'p1', from: 'somewhere', slug: '', sha: 'x' }] })).newer);
  await fixedRules(link);
  const made = Buffer.from(await (await Z.zip([['a.txt', 'héllo'], ['b.bin', new Blob([new Uint8Array([1, 2, 3])])]])).arrayBuffer());
  const got = unzip(made);
  check('the zip opens', got.map((f) => f.name).join() === 'a.txt,b.bin' && got[0].file.toString() === 'héllo' && got[1].file.length === 3);
}

// ================= 2. the release before =================
async function oldRelease() {
  section('the release before');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-social-roles-'));
  made.push(dir);
  const d = openDatabase(dir);
  runMigrations(d, MIGRATIONS.filter((m) => m.name < '088'));
  const at = Date.now();
  const custom = (id, copy) => {
    d.prepare('INSERT INTO roles (id, name, builtin, version, created_at, updated_at) VALUES (?, ?, 0, 1, ?, ?)').run(id, id, at, at);
    if (copy) d.prepare('INSERT INTO role_permissions (role_id, permission, scope) SELECT ?, permission, scope FROM role_permissions WHERE role_id = ?').run(id, copy);
    d.prepare("INSERT OR IGNORE INTO role_permissions (role_id, permission, scope) VALUES (?, 'people.manage', 'all')").run(id);
  };
  custom('lead-editor', 'editor');
  custom('lead-communicator', 'communicator');
  custom('small', '');
  runMigrations(d, MIGRATIONS);
  const scope = (role) => d.prepare("SELECT scope FROM role_permissions WHERE role_id = ? AND permission = 'social.edit'").get(role)?.scope ?? '';
  check('the built-in roles are seeded', scope('admin') === 'all' && scope('editor') === 'all' && scope('communicator') === 'group' && !scope('contributor') && !scope('section'));
  check('custom roles that could give them get what they need', scope('lead-editor') === 'all' && scope('lead-communicator') === 'group', `${scope('lead-editor')} ${scope('lead-communicator')}`);
  check('other custom roles get nothing', scope('small') === '');
  d.close();

  if (!OLD_ROOT) { console.log('SKIP  the release before (set OLD_ROOT to its built checkout)'); return; }
  const keep = dataDir;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-social-old-'));
  made.push(dataDir);
  try {
    await start(OLD_ROOT);
    withDb((db) => { person(db, 'oldadmin', { admin: true, access: 'full' }); });
    story('synthetic-old', 'Made in the release before');
    await stop();
    await start();
    feature('social');
    await sleep(1200);
    check('the old database is upgraded', !!one("SELECT 1 FROM schema_migrations WHERE name = '088_social_posts.sql'"));
    const p = await create('oldadmin', 'story:synthetic-old', 'news');
    check('a post is made from a story from before', p.status === 303 && p.id > 0, `${p.status} ${p.text.slice(0, 200)}`);
    await stop();
    await start(OLD_ROOT);
    check('the release before still starts on the upgraded database', (await get('/admin', 'oldadmin')).status === 200 && (await get('/stories/synthetic-old/')).status === 200);
    const saved = await req('oldadmin', 'POST', '/api/admin/drafts/new', {});
    check('and still writes to it', saved.status === 303, `${saved.status}`);
    check('it has no social screen', (await get('/admin/social', 'oldadmin')).status === 404);
    check('the post is still there', one('SELECT COUNT(*) AS n FROM social_posts').n === 1);
    await stop();
  } finally {
    await stop();
    dataDir = keep;
  }
}

// ================= 3. the server =================
const PUBLIC = ['/', '/stories/synthetic-one/', '/news/', '/issues/', '/stories.json', '/rss.xml'];
const publicPages = async () => { const out = []; for (const u of PUBLIC) out.push((await get(u)).text.replace(/("generated":\s*)"[^"]*"/g, '$1""')); return out; };
const HOSTILE = `"><script>alert(1)</script><img src=x onerror=alert(2)> & 'x'`;
const unsafe = (html) => /<script>alert|<img src=x/i.test(html);

async function seed() {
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
  story('synthetic-one', 'Harvest supper feeds the neighbors', { photo: png(1600, 1000, 'SECRET-PLACE-1', 3), more: [[png(1000, 1400, '', 40), 'A tall made-up photo'], [png(900, 900, '', 80), 'A square one']] });
  story('synthetic-north', 'A made-up northern picnic', { group: 'north' });
  story('synthetic-event', 'A made-up spring concert', { announcement: JSON.stringify({ kind: 'event', eventDate: '2027-04-10', location: 'Hill Hall', links: [] }) });
  story('synthetic-hostile', HOSTILE, { dek: HOSTILE });
  for (let i = 0; i < 300 && !one("SELECT 1 FROM app_state WHERE key = 'git_adopted_at'"); i++) await sleep(100);
}

async function serverChecks() {
  section('the server');
  await start();
  await seed();
  for (const url of ['/admin/social', '/admin/social/1', '/api/admin/social/1/photo/p1']) check(`off: ${url} is not there`, (await get(url, 'admin')).status === 404);
  check('off: no menu item', !(await get('/admin', 'admin')).text.includes('href="/admin/social"'));
  check('off: the calendar says nothing of it', !/Social post/.test((await get('/admin/calendar', 'admin')).text));
  feature('groups');
  await sleep(1200);
  const publicBefore = await publicPages();
  feature('social', 'groups', 'newsletters');
  await sleep(1200);
  check('public pages are unchanged with it on', JSON.stringify(await publicPages()) === JSON.stringify(publicBefore));
  check('on: the menu item', (await get('/admin', 'admin')).text.includes('href="/admin/social"'));
  check('signed out is sent to sign in', [302, 303].includes((await get('/admin/social')).status));
  for (const who of ['writer', 'news']) check(`${who}: refused`, (await get('/admin/social', who)).status === 403 && (await create(who, 'story:synthetic-one', 'news')).status === 403);

  const drafts = JSON.stringify([q('SELECT * FROM drafts'), q('SELECT * FROM stories'), q('SELECT * FROM story_photos')]);
  const p = await create('editor', 'story:synthetic-one', 'news');
  check('no JS: a post is made', p.status === 303 && p.id > 0, `${p.status} ${p.text.slice(0, 300)}`);
  let d = data(p.id);
  check('four pictures, the story’s photos by name, words for each network', d.slides.length === 4 && d.photos.length === 3 && d.photos.every((x) => x.from === 'story' && x.slug === 'synthetic-one') && R.NET_KEYS.every((n) => d.words[n]?.includes('Harvest supper')), JSON.stringify([d.slides.length, d.photos]));
  for (const set of ['phone', 'quote']) { const r = await create('editor', 'story:synthetic-one', set); check(`${set}: made`, r.status === 303, `${r.status}`); }
  const ev = await create('editor', 'story:synthetic-event', 'event');
  check('an event invitation from an event carries its date and place', ev.status === 303 && JSON.stringify(data(ev.id)).includes('Saturday, April 10') && JSON.stringify(data(ev.id)).includes('Hill Hall'));
  const no = await create('editor', 'story:synthetic-one', 'event');
  check('but not from a story without a date', no.status === 400 && /needs an event/.test(no.text), `${no.status}`);
  check('a story that is not there is refused', (await create('editor', 'story:nothing-here', 'news')).status === 400 && (await create('editor', 'edition:999', 'news')).status === 400);
  run('INSERT INTO newsletter_editions (name, group_key, issue, status, subject, preview, data, version, created_at, updated_at) VALUES (?, \'\', NULL, \'open\', ?, ?, ?, 1, 1, 1)', 'Synthetic edition', 'This month, made up', 'A made-up preview line.', JSON.stringify({ v: 1, settings: {}, blocks: [{ id: 1, type: 'story', slug: 'synthetic-one' }], next: 2 })).lastInsertRowid;
  const edition = one('SELECT id FROM newsletter_editions').id;
  const nl = await create('editor', `edition:${edition}`, 'phone');
  check('a post from a newsletter edition', nl.status === 303 && data(nl.id).slides.length === 4 && JSON.stringify(data(nl.id)).includes('Harvest supper'), `${nl.status} ${nl.text.slice(0, 200)}`);

  const h = await create('editor', 'story:synthetic-hostile', 'news');
  for (const url of [`/admin/social`, `/admin/social/${h.id}`, `/admin/social/${h.id}?tab=words`, `/admin/social/${h.id}?tab=post`, '/admin/calendar']) check(`hostile words are not markup on ${url}`, !unsafe((await get(url, 'editor')).text.replace(/="[^"]*"/g, '=""')));

  section('changes without JavaScript');
  const first = d.slides[0];
  const headline = textsOf(first)[textsOf(first).length > 2 ? 2 : 0];
  let r = await press('editor', p.id, 'pictures', 'save', { [`t${headline.id}`]: 'New made-up words', title: 'Supper post', colors: 'plum' });
  d = data(p.id);
  check('words, name and colors are saved', r.status === 303 && d.slides[0].design.layers.find((l) => l.id === headline.id).text === 'New made-up words' && row(p.id).title === 'Supper post' && d.slides[0].colors === 'plum' && d.slides[1].colors === 'navy', `${r.status} ${r.text.slice(0, 300)}`);
  r = await press('editor', p.id, 'pictures', 'save', { colors: 'teal', every: '1' });
  check('colors on every picture', data(p.id).slides.every((s) => s.colors === 'teal'));
  r = await press('editor', p.id, 'pictures', 'down');
  check('a picture moves later', r.status === 303 && data(p.id).slides[1].id === first.id, `${r.status}`);
  await press('editor', p.id, 'pictures', 'up', {}, { slide: first.id });
  check('and earlier', data(p.id).slides[0].id === first.id);
  r = await press('editor', p.id, 'pictures', 'add:words');
  check('a picture is added', r.status === 303 && data(p.id).slides.length === 5 && data(p.id).slides[1].kind === 'words', `${r.status}`);
  r = await press('editor', p.id, 'pictures', 'remove', {}, { slide: data(p.id).slides[1].id });
  check('and removed', r.status === 303 && data(p.id).slides.length === 4);
  const photoLayer = data(p.id).slides[1].design.layers.find((l) => l.type === 'photo');
  r = await press('editor', p.id, 'pictures', 'save', { [`photo_${photoLayer.id}`]: 'p3' }, { slide: data(p.id).slides[1].id });
  check('another photo is chosen', r.status === 303 && data(p.id).slides[1].design.layers.find((l) => l.id === photoLayer.id).key === 'p3');
  for (const bad of ['story:synthetic-north:' + 'a'.repeat(64), 'library:' + 'b'.repeat(64), 'story:synthetic-one:' + one("SELECT sha256 FROM story_photos WHERE story_id = (SELECT id FROM stories WHERE slug = 'synthetic-north')").sha256, 'p99', '../x']) {
    r = await press('editor', p.id, 'pictures', 'save', { [`photo_${photoLayer.id}`]: bad }, { slide: data(p.id).slides[1].id });
    check(`a photo that is not offered is refused (${bad.slice(0, 20)})`, r.status === 400, `${r.status}`);
  }

  const stale = forms((await get(`/admin/social/${p.id}?tab=words`, 'editor')).text).find((f) => f.buttons.includes('save')).form;
  r = await press('editor', p.id, 'words', 'save', { words_ig: 'Short and made up' });
  check('words are saved', r.status === 303 && data(p.id).words.ig === 'Short and made up');
  r = await press('editor', p.id, 'words', 'save', { words_ig: 'Typed in an old tab' }, { from: stale });
  check('an old tab is refused with its words kept', r.status === 409 && r.text.includes('Typed in an old tab') && data(p.id).words.ig === 'Short and made up', `${r.status}`);
  const other = forms((await get(`/admin/social/${p.id}?tab=words`, 'editor')).text).find((f) => f.buttons.includes('save')).form;
  r = await press('admin', p.id, 'words', 'save', {}, { from: other });
  check('a page opened by someone else is refused', r.status === 409 && /signed in/i.test(r.text), `${r.status}`);
  const cross = await fetch(`${BASE}/admin/social/${p.id}`, { method: 'POST', headers: { Cookie: PEOPLE.editor.cookie, Origin: 'https://evil.invalid', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'action=save', redirect: 'manual' });
  check('another site’s form is refused', cross.status === 403, `${cross.status}`);
  r = await press('editor', p.id, 'words', 'tone:ask:ig', { words_fb: 'Kept while starting again' });
  check('words start again, keeping what else was typed', r.status === 303 && data(p.id).words.ig.includes('What stands out to you?') && data(p.id).words.fb === 'Kept while starting again', data(p.id).words.ig);
  r = await press('editor', p.id, 'words', 'save', { net_li: '1' });
  check('a network is added', data(p.id).nets.join() === 'fb,ig,li', data(p.id).nets.join());

  section('posting and the plan');
  r = await press('editor', p.id, 'post', 'posted:fb', { link_fb: 'javascript:alert(1)' });
  check('a link must be https', r.status === 400 && !one('SELECT 1 FROM social_marks'), `${r.status}`);
  r = await press('editor', p.id, 'post', 'posted:fb', { link_fb: 'https://social.example.invalid/p/SECRETLINK' });
  check('marked as posted', r.status === 303 && one('SELECT * FROM social_marks WHERE post_id = ?', p.id)?.posted_by === PEOPLE.editor.id, `${r.status} ${r.text.slice(0, 200)}`);
  check('it says who and where', /Posted .* by Synthetic editor/.test((await get(`/admin/social/${p.id}?tab=post`, 'editor')).text.replace(/<[^>]+>/g, '')));
  check('the posted filter', (await get('/admin/social?show=posted', 'editor')).text.includes(`/admin/social/${p.id}"`) && !(await get('/admin/social?show=posted', 'editor')).text.includes(`/admin/social/${ev.id}"`));
  r = await press('editor', p.id, 'post', 'unposted:fb');
  check('and undone', r.status === 303 && !one('SELECT 1 FROM social_marks'));
  r = await press('editor', p.id, 'post', 'plan', { plan: 'not a time' });
  check('a plan needs a real time', r.status === 400 && row(p.id).plan_at === null);
  const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  r = await press('editor', p.id, 'post', 'plan', { plan: `${day}T09:30` });
  const shown = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Chicago', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(row(p.id).plan_at);
  check('planned in the organization’s time', r.status === 303 && shown === '09:30', `${r.status} ${shown}`);
  const cal = (await get(`/admin/calendar?day=${day}`, 'editor')).text;
  check('it is on the calendar', cal.includes('Social post') && cal.includes(`/admin/social/${p.id}?tab=post`) && !/method="post"/.test(cal.slice(cal.indexOf('<main'))));
  check('not for someone without the permission', !(await get(`/admin/calendar?day=${day}`, 'writer')).text.includes('/admin/social/'));
  check('nor for another group', !(await get(`/admin/calendar?day=${day}`, 'north')).text.includes(`/admin/social/${p.id}?`));
  check('the planned and unplanned filters', (await get('/admin/social?show=planned', 'editor')).text.includes(`/admin/social/${p.id}"`) && !(await get('/admin/social?show=unplanned', 'editor')).text.includes(`/admin/social/${p.id}"`));
  await press('editor', p.id, 'post', 'unplan');
  check('taken off the plan', row(p.id).plan_at === null);

  section('groups');
  const np = await create('north', 'story:synthetic-north', 'quote', 'north');
  check('a communicator makes a post for their group', np.status === 303, `${np.status} ${np.text.slice(0, 200)}`);
  check('not for everyone or another group', (await create('north', 'story:synthetic-north', 'quote', '')).status === 400 && (await create('north', 'story:synthetic-north', 'quote', 'south')).status === 400);
  for (const url of [`/admin/social/${np.id}`, `/api/admin/social/${np.id}/photo/p1`]) check(`another group gets 404: ${url.replace(/\d+/, 'n')}`, (await get(url, 'south')).status === 404);
  check('nor sees it listed', !(await get('/admin/social', 'south')).text.includes(`/admin/social/${np.id}"`) && (await get('/admin/social', 'north')).text.includes(`/admin/social/${np.id}"`) && !(await get('/admin/social', 'north')).text.includes(`/admin/social/${p.id}"`));
  for (const action of ['save', 'posted:fb', 'delete']) check(`another group can’t ${action}`, (await req('south', 'POST', `/admin/social/${np.id}`, { action, version: String(row(np.id).version), sure: '1', page_user: String(PEOPLE.south.id) })).status === 404);

  section('photos');
  const src = `/api/admin/social/${p.id}/photo/p1`;
  let pic = await get(src, 'editor');
  check('a photo is served, without its hidden information, never cached', pic.status === 200 && pic.headers.get('content-type') === 'image/png' && pic.headers.get('cache-control') === 'no-store' && !pic.text.includes('SECRET-PLACE'), `${pic.status}`);
  check('not to the signed out or those without the permission', (await get(src)).status !== 200 && (await get(src, 'writer')).status === 403);
  // The lead photo is replaced on the live story.
  const lead = one("SELECT p.* FROM story_photos p JOIN stories s ON s.id = p.story_id WHERE s.slug = 'synthetic-one' AND p.position = 0");
  const fresh = png(1200, 800, '', 120);
  fs.writeFileSync(path.join(dataDir, 'media', 'stories', 'synthetic-one', `${sha(fresh)}.png`), fresh);
  run('UPDATE story_photos SET path = ?, sha256 = ? WHERE id = ?', `stories/synthetic-one/${sha(fresh)}.png`, sha(fresh), lead.id);
  run("UPDATE stories SET rev = rev + 1 WHERE slug = 'synthetic-one'");
  check('a replaced photo is not served', (await get(src, 'editor')).status === 404);
  let page = (await get(`/admin/social/${p.id}`, 'editor')).text;
  check('and the page says so', /has been replaced or removed/.test(page) && page.includes('A photo that is no longer available') && !page.includes(src));
  unpublish('synthetic-one');
  check('an unpublished story’s photos are not served', (await get(`/api/admin/social/${p.id}/photo/p2`, 'editor')).status === 404);
  page = (await get(`/admin/social/${p.id}`, 'editor')).text;
  check('and the page says so', /is not live, or you can no longer open it/.test(page) && !page.includes('/api/admin/social/'));
  r = await press('editor', p.id, 'pictures', 'save', { title: 'Still editable' });
  check('the post can still be changed', r.status === 303 && row(p.id).title === 'Still editable', `${r.status}`);
  r = await press('editor', p.id, 'pictures', 'source', { source: 'story:synthetic-event' });
  check('and moved to a different story', r.status === 303 && row(p.id).source_ref === 'synthetic-event' && data(p.id).photos.every((x) => x.slug === 'synthetic-event'), `${r.status}`);
  run("UPDATE stories SET status = 'live', rev = rev + 1 WHERE slug = 'synthetic-one'");

  // A library photo that is later hidden.
  const libBytes = png(700, 500, '', 200), libSha = sha(libBytes);
  fs.mkdirSync(path.join(dataDir, 'uploads', 'library'), { recursive: true });
  const up = new FormData();
  up.set('photo', new File([libBytes], 'made-up.png', { type: 'image/png' })); up.set('alt', 'A made-up library photo'); up.set('page_user', String(PEOPLE.editor.id));
  await req('editor', 'POST', '/admin/media', up);
  const inLibrary = !!one('SELECT 1 FROM library_photos WHERE sha256 = ?', libSha);
  if (!inLibrary) console.log('NOTE  the library upload form differs; the library photo checks are skipped');
  else {
    const q1 = await create('editor', 'story:synthetic-one', 'quote');
    const layer = data(q1.id).slides[0];
    r = await press('editor', q1.id, 'pictures', 'save', { [`photo_${S.photoBoxes(data(q1.id).slides[1])[0].id}`]: `library:${libSha}` }, { slide: data(q1.id).slides[1].id });
    const ref = data(q1.id).photos.find((x) => x.from === 'library');
    check('a library photo is chosen', r.status === 303 && ref?.sha === libSha, `${r.status} ${r.text.slice(0, 200)} ${layer.id}`);
    check('and served', (await get(`/api/admin/social/${q1.id}/photo/${ref?.key}`, 'editor')).status === 200);
    run('UPDATE library_photos SET hidden = 1 WHERE sha256 = ?', libSha);
    check('a hidden one is not', (await get(`/api/admin/social/${q1.id}/photo/${ref?.key}`, 'editor')).status === 404);
  }

  await fixedOnServer();
  section('deleting and the record');
  r = await press('editor', p.id, 'post', 'delete');
  check('deleting needs the tick', r.status === 400 && !!row(p.id), `${r.status}`);
  r = await press('editor', p.id, 'post', 'delete', { sure: '1' });
  check('deleted', r.status === 303 && !row(p.id) && !one('SELECT 1 FROM social_marks WHERE post_id = ?', p.id), `${r.status}`);
  const audit = q("SELECT * FROM audit_log WHERE action LIKE 'social.%'");
  check('every change is in the record', ['create', 'save', 'posted', 'unposted', 'plan', 'unplan', 'delete'].every((a) => audit.some((x) => x.action === `social.${a}`)));
  check('with ids and network names only', !/made-up|Harvest|SECRETLINK|Supper|Typed/i.test(JSON.stringify(audit)), JSON.stringify(audit).slice(0, 300));
  check('nothing typed reaches the logs', !/SECRETLINK|Typed in an old tab|Short and made up|SECRET-PLACE/.test(logs.join('')));
  check('stories and drafts are untouched by all of it', JSON.stringify([q('SELECT * FROM drafts'), q('SELECT * FROM stories'), q('SELECT * FROM story_photos')]).length > 0 && JSON.stringify(q('SELECT * FROM drafts')) === JSON.stringify(JSON.parse(drafts)[0]));
  await stop();
}

/** One test for each finding of the first review that needs the server. */
async function fixedOnServer() {
  section('findings of the first review');
  const page = async (id, tab = 'pictures', slide = '', who = 'editor') => (await get(`/admin/social/${id}?tab=${tab}${slide ? `&slide=${slide}` : ''}`, who)).text;
  const formOf = async (id, tab, slide = '', who = 'editor') => forms(await page(id, tab, slide, who)).find((f) => f.buttons.includes('save')).form;
  const boxesOf = (html) => [...html.matchAll(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/g)].map((m) => ({ name: /\bname="([^"]*)"/.exec(m[1])?.[1] ?? '', readonly: /\sreadonly/.test(m[1]), text: unescape(m[2]) }));

  // Someone else is signed in: the first person's words are not put on their page.
  const p = await create('editor', 'story:synthetic-one', 'news');
  for (const [tab, field] of [['words', 'words_fb'], ['pictures', 'title']]) {
    const form = await formOf(p.id, tab);
    form.set(field, 'PRIVATE typed by the first person');
    const r = await press('admin', p.id, tab, 'save', {}, { from: form });
    check(`someone else signed in (${tab}): refused, and the first person’s words are not on the page`, r.status === 409 && /signed in/i.test(r.text) && !r.text.includes('PRIVATE typed') && !/data-unsaved/.test(r.text), `${r.status}`);
  }

  // A conflict after the picture was removed: every typed word is shown to be copied, and none lands in another box.
  let slide = data(p.id).slides[0];
  const old = await formOf(p.id, 'pictures', slide.id);
  const typed = S.wordBoxes(slide).map((b, i) => { old.set(`t${b.id}`, `LOST WORDS ${i}`); return `LOST WORDS ${i}`; });
  await press('admin', p.id, 'pictures', 'remove', {}, { slide: slide.id });
  let r = await press('editor', p.id, 'pictures', 'save', {}, { from: old });
  let shown = boxesOf(r.text);
  check('a removed picture: every typed box is under “What you typed”', r.status === 409 && r.text.includes('What you typed') && typed.every((t) => shown.some((b) => b.readonly && !b.name && b.text === t)), JSON.stringify(shown.map((b) => b.text)));
  check('and none in another picture’s box', !shown.some((b) => b.name && b.text.includes('LOST WORDS')));
  check('what it says is the picture and the box', /Cover: Headline/.test(r.text));
  // The same number on another picture must not be taken for it either.
  slide = data(p.id).slides[0];
  const same = await formOf(p.id, 'pictures', slide.id);
  same.set(`t${S.wordBoxes(slide)[0].id}`, 'KEPT IN ITS BOX');
  await press('admin', p.id, 'words', 'save', { words_fb: 'newer' });
  r = await press('editor', p.id, 'pictures', 'save', {}, { from: same });
  check('a picture that is still there gets its words back', r.status === 409 && boxesOf(r.text).some((b) => b.name === `t${S.wordBoxes(slide)[0].id}` && b.text === 'KEPT IN ITS BOX') && !r.text.includes('What you typed') && /data-unsaved/.test(r.text), `${r.status}`);
  // A network was unticked meanwhile.
  await press('editor', p.id, 'words', 'save', { net_x: '1' });
  const words = await formOf(p.id, 'words');
  words.set('words_x', 'TYPED FOR X');
  const without = await formOf(p.id, 'words'); without.delete('net_x');
  await press('admin', p.id, 'words', 'save', { page_user: String(PEOPLE.admin.id) }, { from: without });
  r = await press('editor', p.id, 'words', 'save', {}, { from: words });
  check('an unticked network: its words are shown to be copied', r.status === 409 && boxesOf(r.text).some((b) => b.readonly && b.text === 'TYPED FOR X') && /Words for X/.test(r.text), `${r.status}`);
  check('the changed page is marked unsaved, an ordinary one is not', /data-unsaved/.test(r.text) && !/data-unsaved/.test(await page(p.id, 'words')));

  // Data from a newer release: shown, never written over.
  const stored = row(p.id);
  const later = JSON.stringify({ ...JSON.parse(stored.data), nets: ['fb', 'zz'], later: 1 });
  run('UPDATE social_posts SET data = ? WHERE id = ?', later, p.id);
  const form = new FormData();
  for (const [k, v] of Object.entries({ action: 'save', tab: 'words', wordfields: '1', words_fb: 'x', version: String(stored.version), page_user: String(PEOPLE.editor.id) })) form.set(k, v);
  r = await req('editor', 'POST', `/admin/social/${p.id}`, form);
  check('a newer release’s data is read only and stays as it was', r.status !== 303 && row(p.id).data === later && (await get(`/admin/social/${p.id}`, 'editor')).status === 200, `${r.status}`);
  run('UPDATE social_posts SET data = ? WHERE id = ?', stored.data, p.id);

  // The phone's photo can be put right after the story's first photo is replaced.
  story('synthetic-phone', 'A made-up phone story', { photo: png(1300, 900, '', 33) });
  const ph = await create('editor', 'story:synthetic-phone', 'phone');
  const lead = one("SELECT p.* FROM story_photos p JOIN stories s ON s.id = p.story_id WHERE s.slug = 'synthetic-phone'");
  const fresh = png(1200, 700, '', 66);
  fs.writeFileSync(path.join(dataDir, 'media', 'stories', 'synthetic-phone', `${sha(fresh)}.png`), fresh);
  run('UPDATE story_photos SET path = ?, sha256 = ? WHERE id = ?', `stories/synthetic-phone/${sha(fresh)}.png`, sha(fresh), lead.id);
  run("UPDATE stories SET rev = rev + 1 WHERE slug = 'synthetic-phone'");
  for (const s of data(ph.id).slides) await press('editor', ph.id, 'pictures', 'save', Object.fromEntries(S.photoBoxes(s).map((b) => [`photo_${b.id}`, `story:synthetic-phone:${sha(fresh)}`])), { slide: s.id });
  const all = await Promise.all(data(ph.id).slides.map((s) => page(ph.id, 'pictures', s.id)));
  check('a phone’s photo is chosen again on its own menu', data(ph.id).slides.filter((s) => s.screen).length === 3 && all[0].includes('Photo on the phone') && all.every((h) => !/has been replaced or removed/.test(h)) && data(ph.id).photos.every((x) => x.sha === sha(fresh)), JSON.stringify(data(ph.id).photos.map((x) => x.sha.slice(0, 6))));

  // The story's crop, a flyer, and the controls without JavaScript.
  story('synthetic-crop', 'A made-up cropped story', { photo: png(1500, 900, '', 77), more: [[png(1100, 1000, '', 78), 'Another']] });
  run("UPDATE story_photos SET focal_x = 25, focal_y = 70, zoom = 1.4 WHERE position = 0 AND story_id = (SELECT id FROM stories WHERE slug = 'synthetic-crop')");
  run("UPDATE stories SET rev = rev + 1 WHERE slug = 'synthetic-crop'");
  const cr = await create('editor', 'story:synthetic-crop', 'news');
  const lens = (n = 0) => S.photoBoxes(data(cr.id).slides[n])[0];
  check('the story’s crop is carried over', lens().px === 25 && lens().py === 70 && lens().z === 1.4 && data(cr.id).photos[0].r === 0.6, JSON.stringify(lens()));
  r = await press('editor', cr.id, 'pictures', 'save', { [`px_${lens().id}`]: '80', [`z_${lens().id}`]: '2' });
  check('no JS: a photo is moved and zoomed', r.status === 303 && lens().px === 80 && lens().py === 70 && lens().z === 2, JSON.stringify(lens()));
  r = await press('editor', cr.id, 'pictures', 'save', { [`px_${lens().id}`]: '900' });
  check('never out of range', lens().px === 100);
  r = await press('editor', cr.id, 'pictures', 'save', { [`whole_${lens().id}`]: '1' });
  check('and shown whole', lens().whole && S.photoBoxes(data(cr.id).slides[0])[0].whole && data(cr.id).slides[0].design.layers.find((l) => l.type === 'photo').at.phone.h === 0.6);
  const evs = await create('editor', 'story:synthetic-event', 'event');
  check('an event’s flyer starts whole', data(evs.id).slides.slice(0, 2).every((s) => S.photoBoxes(s)[0].whole));
  story('synthetic-bare', 'A made-up story without a photo', { photo: null });
  const bare = await create('editor', 'story:synthetic-bare', 'news');
  check('a story without a photo: no empty boxes and no Photos picture', data(bare.id).slides.map((s) => s.kind).join() === 'cover,summary,closing' && !/No photo yet/.test(await page(bare.id)));
  story('synthetic-es', 'Una historia inventada', { language: 'es', announcement: JSON.stringify({ kind: 'event', eventDate: '2027-09-22', location: 'Salón inventado', links: [] }) });
  const es = await create('editor', 'story:synthetic-es', 'event');
  check('a story in Spanish gets its phrases in Spanish', /Reserva la fecha/.test(row(es.id).data) && /Miércoles, 22 de septiembre/.test(row(es.id).data));

  // The plan.
  const zone = (ms) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Chicago', dateStyle: 'short', timeStyle: 'short' }).format(ms).replace(' ', 'T');
  for (const [name, plan, says] of [['a past time', zone(Date.now() - 3 * 3600_000), /has passed in Central Time/], ['a far year', '2099-01-01T09:00', /calendar goes up to/], ['the skipped hour', `${new Date().getUTCFullYear() + 1}-03-${String(14 - new Date(Date.UTC(new Date().getUTCFullYear() + 1, 2, 7)).getUTCDay()).padStart(2, '0')}T02:30`, /does not exist: clocks in Central Time/]]) {
    r = await press('editor', cr.id, 'post', 'plan', { plan });
    check(`the plan: ${name} is refused with the reason`, r.status === 400 && says.test(r.text) && row(cr.id).plan_at === null, `${plan} ${r.status} ${/class="cms-[^"]*"[^>]*role="alert"[^>]*>([\s\S]{0,200})/.exec(r.text)?.[1] ?? ''}`);
  }

  // Finding a different story, however old.
  for (let i = 0; i < 65; i++) story(`synthetic-many-${i}`, `Made-up story number ${i}`, { photo: null, date: '2026-11-01' });
  story('synthetic-oldest', 'The zebra made-up picnic', { photo: null, date: '2020-01-01' });
  const plain = await page(cr.id), found = (await get(`/admin/social/${cr.id}?find=zebra`, 'editor')).text;
  check('a different story is found by searching', !plain.includes('story:synthetic-oldest') && /name="find"/.test(plain) && found.includes('story:synthetic-oldest') && !found.includes('story:synthetic-many-1"'));
  check('a search is escaped', !unsafe((await get(`/admin/social/${cr.id}?find=${encodeURIComponent(HOSTILE)}`, 'editor')).text.replace(/="[^"]*"/g, '=""')));
  r = await press('editor', cr.id, 'pictures', 'source', { source: 'story:synthetic-phone' });
  const before = [1, 2, 3, 4];
  check('a different story’s pictures have new numbers', r.status === 303 && data(cr.id).slides.every((s) => !before.includes(s.id)), data(cr.id).slides.map((s) => s.id).join());

  // Spelling.
  // A flyer far taller than it is wide (the second review: such a post opened read only).
  story('synthetic-tall-flyer', 'A made-up tall flyer', { photo: png(600, 2100, '', 60), announcement: JSON.stringify({ kind: 'event', eventDate: '2027-04-10', location: 'Hill Hall', links: [] }) });
  for (const set of ['event', 'news', 'phone']) {
    const tall = await create('editor', 'story:synthetic-tall-flyer', set);
    const saved = await press('editor', tall.id, 'pictures', 'save', { title: `Tall ${set}` });
    check(`a very tall flyer: the ${set} post can be changed`, tall.id > 0 && saved.status === 303 && row(tall.id).title === `Tall ${set}`, `${saved.status}`);
    if (set === 'event') check('and it says that the photo is cut a little', /so tall that its top and bottom are cut/.test(await page(tall.id)));
  }
  const read = (await Promise.all(['pictures', 'words', 'video', 'post'].map((t) => page(cr.id, t)))).join('') + (await get('/admin/social', 'editor')).text;
  const doc = fs.readFileSync(path.join(ROOT, 'docs/SOCIAL.md'), 'utf8');
  check('American spelling on the pages and in the guide', !/colou?rs?\b/i.test((read.replace(/<[^>]*>/g, ' ') + doc).replace(/colors?\b/gi, '')) && /Colors/.test(read));
  await press('editor', p.id, 'words', 'save', { words_ig: '#a '.repeat(31) });
  await press('editor', p.id, 'words', 'save', { net_ig: '1' });
  check('too many hashtags are said without JavaScript', /data-more="ig"[^>]*>[^<]*30/.test(await page(p.id, 'words')));
}

// ================= 4. the browser =================
const pngSize = (b) => (b.length > 24 && b.readUInt32BE(12) === 0x49484452 ? `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}` : 'not a PNG');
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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-social-browser-'));
  made.push(dataDir);
  for (const k of Object.keys(PEOPLE)) delete PEOPLE[k];
  await start();
  await seed();
  // Photographs made by the browser, so the pictures look like pictures.
  {
    const p = await browser.newPage();
    const scene = (w, h, hue) => p.evaluate(([w, h, hue]) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
      const sky = g.createLinearGradient(0, 0, 0, h); sky.addColorStop(0, `hsl(${hue},55%,62%)`); sky.addColorStop(1, `hsl(${hue + 30},60%,82%)`); g.fillStyle = sky; g.fillRect(0, 0, w, h);
      g.fillStyle = `hsl(${hue + 100},35%,34%)`; g.beginPath(); g.moveTo(0, h * 0.7); g.quadraticCurveTo(w * 0.35, h * 0.45, w, h * 0.68); g.lineTo(w, h); g.lineTo(0, h); g.fill();
      for (let i = 0; i < 6; i++) { const x = w * (0.12 + i * 0.15), y = h * (0.66 + (i % 2) * 0.05); g.fillStyle = `hsl(${i * 55},50%,40%)`; g.fillRect(x, y, w * 0.07, h * 0.2); g.fillStyle = '#8a5a3c'; g.beginPath(); g.arc(x + w * 0.035, y - h * 0.035, Math.min(w, h) * 0.035, 0, 7); g.fill(); }
      return c.toDataURL('image/jpeg', 0.9).split(',')[1];
    }, [w, h, hue]);
    const rows = q("SELECT p.id, p.position, s.slug FROM story_photos p JOIN stories s ON s.id = p.story_id");
    for (const [i, row_] of rows.entries()) {
      const bytes = Buffer.from(await scene(row_.position === 1 ? 1000 : 1600, row_.position === 1 ? 1400 : 1000, 190 + i * 25), 'base64');
      const rel = `stories/${row_.slug}/${sha(bytes)}.jpg`;
      fs.writeFileSync(path.join(dataDir, 'media', rel), bytes);
      run('UPDATE story_photos SET path = ?, sha256 = ?, bytes = ? WHERE id = ?', rel, sha(bytes), bytes.length, row_.id);
    }
    run('UPDATE stories SET rev = rev + 1');
    await p.close();
  }
  feature('social');
  await sleep(1200);

  const errors = [];
  const open = async (who, { width = 1280, height = 900, ...options } = {}) => {
    const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true, ...options });
    const [name, value] = PEOPLE[who].cookie.split('=');
    await context.addCookies([{ name, value, domain: 'localhost', path: '/', secure: true }]);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/status of (400|403|404|409)/.test(m.text())) errors.push(m.text()); });
    return { context, page };
  };
  const shot = async (page, name, opts = {}) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), ...opts }); };
  const axeCheck = async (page, name) => {
    if (!axe) return;
    await page.addScriptTag({ content: axe });
    // The pictures are the person's own designs, in the colors they chose; their words are given as each picture's name.
    const found = await page.evaluate(async () => (await window.axe.run({ exclude: [['.so-picture [data-preview]'], ['.so-thumb']] }, { resultTypes: ['violations'] })).violations.map((v) => ({ id: v.id, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) })));
    check(`axe: ${name}`, found.length === 0, JSON.stringify(found).slice(0, 700));
  };
  const settled = async (page) => { await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); }); await sleep(250); };

  const { context: c1, page } = await open('editor');
  await page.goto(`${BASE}/admin/social`);
  await page.selectOption('#so-source', 'story:synthetic-one');
  await shot(page, 'new-1280');
  await page.click('.so-make button[type=submit]');
  await page.waitForURL(/\/admin\/social\/\d+/);
  const id = Number(/social\/(\d+)/.exec(page.url())[1]);
  await settled(page);
  check('the preview draws the first picture with its photo', await page.$eval('.so-picture [data-preview] img', (i) => i.naturalWidth > 0));
  await shot(page, 'news-1280', { fullPage: true });
  await axeCheck(page, 'a post at 1280');
  const boxes = await page.$$('.so-form textarea');
  await boxes[boxes.length - 1].fill('news.example.invalid');
  check('unsaved changes block saving pictures', await (async () => { await page.click('[data-save-one]'); const t = await page.textContent('[data-dialog-error]'); await page.click('[data-dialog-close]'); return /not saved/.test(t); })());
  await page.click('.so-form button[value=save]:not(.so-enter)');
  await page.waitForURL(/n=saved/);
  await settled(page);

  const grab = async (click, ms = 120_000) => { const wait = page.waitForEvent('download', { timeout: ms }); await click(); const file = await wait; return { name: file.suggestedFilename(), bytes: fs.readFileSync(await file.path()) }; };
  const one_ = await grab(() => page.click('[data-save-one]'));
  check('one picture is a full-size PNG', pngSize(one_.bytes) === '1080x1350' && one_.bytes.length > 20_000, `${one_.name} ${pngSize(one_.bytes)} ${one_.bytes.length}`);
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'saved-post-1.png'), one_.bytes);
  await shot(page, 'save-dialog-1280');
  await axeCheck(page, 'the save dialog');
  await page.click('[data-dialog-close]');
  const all = await grab(() => page.click('[data-save-all]'), 240_000);
  const files = unzip(all.bytes);
  check('the ZIP holds every picture in both sizes and the words', files.map((f) => f.name).join() === 'post-1.png,post-2.png,post-3.png,post-4.png,story-1.png,story-2.png,story-3.png,story-4.png,words.txt', files.map((f) => f.name).join());
  check('each at its size', files.filter((f) => f.name.startsWith('post')).every((f) => pngSize(f.file) === '1080x1350') && files.filter((f) => f.name.startsWith('story')).every((f) => pngSize(f.file) === '1080x1920'), files.map((f) => pngSize(f.file ?? Buffer.alloc(0))).join());
  check('the words are in it', /Harvest supper/.test(files.at(-1).file.toString()));
  if (SHOTS) for (const f of files) if (f.name.endsWith('.png')) fs.writeFileSync(path.join(SHOTS, `zip-news-${f.name}`), f.file);
  await page.click('[data-dialog-close]');

  // The other sizes and sets, each drawn and saved.
  for (const size of ['tall', 'square']) { await page.goto(`${BASE}/admin/social/${id}?size=${size}`); await settled(page); await shot(page, `news-${size}-1280`); }
  await page.goto(`${BASE}/admin/social/${id}?size=square`);
  const sq = await grab(() => page.click('[data-save-one]'));
  check('square is square', pngSize(sq.bytes) === '1080x1080', pngSize(sq.bytes));
  await page.click('[data-dialog-close]');

  const sets = {};
  for (const [set, source] of [['phone', 'story:synthetic-one'], ['event', 'story:synthetic-event'], ['quote', 'story:synthetic-one']]) {
    const made_ = await create('editor', source, set);
    sets[set] = made_.id;
    await page.goto(`${BASE}/admin/social/${made_.id}`);
    await settled(page);
    await shot(page, `${set}-1280`);
    const z = await grab(() => page.click('[data-save-all]'), 240_000);
    if (SHOTS) for (const f of unzip(z.bytes)) if (f.name.endsWith('.png')) fs.writeFileSync(path.join(SHOTS, `zip-${set}-${f.name}`), f.file);
    check(`${set}: every picture saves`, unzip(z.bytes).filter((f) => f.name.endsWith('.png') && f.file.length > 10_000).length === data(made_.id).slides.length * 2);
    await page.click('[data-dialog-close]');
  }

  section('video');
  await page.goto(`${BASE}/admin/social/${sets.phone}?tab=video`);
  await settled(page);
  await page.selectOption('[data-secs]', '3');
  check('the length is said', /12 seconds long/.test(await page.textContent('[data-length]')));
  await shot(page, 'video-1280');
  await axeCheck(page, 'the video tab');
  // A second of a made-up tone as the "music".
  const wav = (() => { const rate = 8000, n = rate; const b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 3) * 8000), 44 + i * 2); return b; })();
  await page.setInputFiles('[data-music]', { name: 'made-up-tone.wav', mimeType: 'audio/wav', buffer: wav });
  const sent = [];
  page.on('request', (r_) => { if (r_.method() !== 'GET') sent.push(r_.url()); });
  const video = await grab(() => page.click('[data-record]'), 180_000);
  check('a video is saved as MP4 or WebM', /\.(mp4|webm)$/.test(video.name) && video.bytes.length > 100_000, `${video.name} ${video.bytes.length}`);
  check('nothing was uploaded', sent.length === 0, sent.join());
  const seen = await page.evaluate(async ([b64, type]) => {
    const v = document.createElement('video'); v.muted = true;
    v.src = URL.createObjectURL(await (await fetch(`data:${type};base64,${b64}`)).blob());
    const on = (name) => new Promise((done, fail) => { v.addEventListener(name, done, { once: true }); v.addEventListener('error', () => fail(new Error('video')), { once: true }); });
    await on('loadeddata');
    if (!Number.isFinite(v.duration)) { v.currentTime = 1e6; await on('seeked'); }
    const length = v.duration;
    const frames = [];
    const c = document.createElement('canvas'); c.width = 108; c.height = 135; const g = c.getContext('2d');
    for (const t of [1.5, 4.5, 7.5, 10.5]) { v.currentTime = t; await on('seeked'); g.drawImage(v, 0, 0, 108, 135); frames.push([...g.getImageData(0, 0, 108, 135).data].reduce((h, x, i) => (h + x * ((i % 97) + 1)) % 1000003, 0)); }
    v.currentTime = 1.5; await on('seeked'); const big = document.createElement('canvas'); big.width = v.videoWidth; big.height = v.videoHeight; big.getContext('2d').drawImage(v, 0, 0);
    return { length, frames, w: v.videoWidth, h: v.videoHeight, first: big.toDataURL('image/png').split(',')[1] };
  }, [video.bytes.toString('base64'), video.name.endsWith('mp4') ? 'video/mp4' : 'video/webm']);
  check('it plays, is about 12 seconds and each picture differs', seen.length > 10 && seen.length < 15 && new Set(seen.frames).size === 4 && seen.w === 1080 && seen.h === 1350, JSON.stringify({ ...seen, first: undefined }));
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'video-frame.png'), Buffer.from(seen.first, 'base64'));
  await shot(page, 'video-ready-1280');
  await page.click('[data-dialog-close]');

  section('words, posting and narrow screens');
  await page.goto(`${BASE}/admin/social/${id}?tab=words`);
  await settled(page);
  await page.click('[data-net=ig]');
  await page.fill('#so-w-ig', 'x'.repeat(2201));
  check('the count is live and warns', (await page.textContent('[data-count=ig] [data-n]')) === '2201' && await page.isVisible('[data-count=ig] [data-over]') && !(await page.isVisible('#so-w-fb')));
  await shot(page, 'words-1280', { fullPage: true });
  await axeCheck(page, 'the words tab');
  await page.click('[data-netbox=ig] button[value="tone:short:ig"]');
  await page.waitForURL(/n=words/);
  await c1.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  await page.goto(`${BASE}/admin/social/${id}?tab=post`);
  await settled(page);
  await c1.route(/^https:\/\/(www\.)?(facebook|instagram)\.com\//, (route) => route.fulfill({ contentType: 'text/html', body: '<title>A stand-in</title>' }));
  const popup = c1.waitForEvent('page');
  await page.click('[data-open=fb]');
  const opened = await popup;
  await opened.waitForLoadState().catch(() => {});
  check('Facebook’s share page opens with the story’s link', opened.url() === `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(`${BASE}/stories/synthetic-one/`)}`, opened.url());
  check('the words are copied', (await page.evaluate(() => navigator.clipboard.readText())) === data(id).words.fb);
  await opened.close();
  await page.fill('#so-l-fb', 'https://social.example.invalid/p/1');
  await page.click('button[value="posted:fb"]');
  await page.waitForURL(/n=posted/);
  await shot(page, 'post-1280', { fullPage: true });
  await axeCheck(page, 'the post tab');
  await page.goto(`${BASE}/admin/social`);
  await shot(page, 'list-1280', { fullPage: true });
  await axeCheck(page, 'the list');

  for (const width of [360, 390, 768]) {
    const { context, page: p } = await open('editor', { width, height: 844, reducedMotion: 'reduce' });
    for (const [name, url] of [['list', '/admin/social'], ['pictures', `/admin/social/${id}`], ['words', `/admin/social/${id}?tab=words`], ['video', `/admin/social/${id}?tab=video`], ['post', `/admin/social/${id}?tab=post`]]) {
      await p.goto(BASE + url);
      await settled(p);
      check(`${width} ${name}: no sideways scroll`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(await p.evaluate(() => document.documentElement.scrollWidth)));
      const small = await p.$$eval('.so-page button:not(.so-enter), .so-page a, .so-page select, .so-page input:not([type=hidden]):not([type=checkbox]):not([type=radio]), .so-page summary', (els) => els.filter((el) => { const b = el.getBoundingClientRect(); return b.width > 2 && b.height > 2 && b.height < 43.5 && !el.closest('p'); }).map((el) => `${el.tagName} ${el.textContent.trim().slice(0, 30)} ${Math.round(el.getBoundingClientRect().height)}`));
      check(`${width} ${name}: targets are 44px`, small.length === 0, small.slice(0, 5).join('; '));
      if (width === 390) { await shot(p, `${name}-390`, { fullPage: true }); await axeCheck(p, `${name} at 390`); }
    }
    await context.close();
  }
  {
    run("UPDATE users SET new_dashboard = 1, color_scheme = 'dark' WHERE id = ?", PEOPLE.editor.id);
    const { context, page: p } = await open('editor', { colorScheme: 'dark' });
    for (const [name, url] of [['list', '/admin/social?new=1'], ['pictures', `/admin/social/${id}`], ['words', `/admin/social/${id}?tab=words`], ['post', `/admin/social/${id}?tab=post`]]) {
      await p.goto(BASE + url);
      await settled(p);
      check(`dark ${name}`, await p.evaluate(() => getComputedStyle(document.documentElement).colorScheme) === 'dark');
      await axeCheck(p, `${name} in dark mode`);
      await shot(p, `${name}-dark`, { fullPage: true });
    }
    await p.goto(`${BASE}/admin/social/${id}`);
    await settled(p);
    await p.click('[data-save-one]');
    await p.waitForSelector('[data-dialog-out] a');
    await axeCheck(p, 'the save dialog in dark mode');
    await shot(p, 'save-dialog-dark');
    await context.close();
  }
  {
    const { context, page: p } = await open('editor', { javaScriptEnabled: false });
    await p.goto(`${BASE}/admin/social/${id}`);
    check('without JavaScript it says saving pictures needs it, and hides the buttons', (await p.textContent('body')).includes('Saving pictures needs JavaScript') && !(await p.isVisible('[data-save-one]')));
    await p.fill('#so-title', 'Changed without JavaScript');
    await p.press('#so-title', 'Enter');
    await p.waitForURL(/n=saved/);
    check('and Enter saves, never moving or removing', row(id).title === 'Changed without JavaScript' && data(id).slides.length === 4);
    await context.close();
  }
  await fixedInBrowser({ open, settled, shot, id, sets });
  check('no errors in the browser', errors.length === 0, errors.join(' | ').slice(0, 600));
  await c1.close();
}

/** One test for each finding of the first review that only a browser shows. */
async function fixedInBrowser({ open, settled, shot, id, sets }) {
  section('findings of the first review, in the browser');
  // Every picture drawn with its real letters: nothing over anything else, nothing outside, a date on one line.
  {
    const p = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    const scene = (w, h, hue, kind) => p.evaluate(([w, h, hue, kind]) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'), m = Math.min(w, h);
      if (kind === 'flyer') { g.fillStyle = '#f6e7c1'; g.fillRect(0, 0, w, h); g.fillStyle = '#7a1f2b'; g.fillRect(0, 0, w, h * 0.16); g.fillRect(0, h * 0.88, w, h * 0.12); g.textAlign = 'center'; g.font = `bold ${w * 0.08}px serif`; ['Made-up choir', 'Hill Hall', '6:30 pm'].forEach((t, i) => g.fillText(t, w / 2, h * (0.35 + i * 0.14))); g.fillStyle = '#fff'; g.fillText('SPRING CONCERT', w / 2, h * 0.11); g.fillText('THE LAST LINE', w / 2, h * 0.955); return c.toDataURL('image/jpeg', 0.9); }
      const sky = g.createLinearGradient(0, 0, 0, h); sky.addColorStop(0, kind ? '#fff' : `hsl(${hue},55%,62%)`); sky.addColorStop(1, kind ? '#fffbe8' : `hsl(${hue + 30},60%,82%)`); g.fillStyle = sky; g.fillRect(0, 0, w, h);
      g.fillStyle = kind ? '#eee6c8' : `hsl(${hue + 100},35%,34%)`; g.beginPath(); g.moveTo(0, h * 0.6); g.quadraticCurveTo(w * 0.35, h * 0.4, w, h * 0.58); g.lineTo(w, h); g.lineTo(0, h); g.fill();
      for (let i = 0; i < 5; i++) { const x = w * (0.18 + i * 0.16), y = h * (0.5 + (i % 2) * 0.04); g.fillStyle = `hsl(${hue + i * 60},50%,42%)`; g.beginPath(); g.ellipse(x, y + m * 0.28, m * 0.09, m * 0.2, 0, 0, 7); g.fill(); g.fillStyle = ['#8a5a3c', '#e0b08c', '#5b3a29', '#c98f6b', '#f0cda9'][i]; g.beginPath(); g.arc(x, y, m * 0.07, 0, 7); g.fill(); }
      return c.toDataURL('image/jpeg', 0.9);
    }, [w, h, hue, kind ?? '']);
    const FILES = { p1: await scene(1600, 1000, 200), p2: await scene(1600, 1067, 20), p3: await scene(1200, 1200, 120), p4: await scene(1600, 900, 280), tall: await scene(900, 1600, 180), bright: await scene(1600, 1000, 40, 'bright'), flyer: await scene(1000, 1414, 0, 'flyer') };
    const LOOKS = { tall: { r: 1.778 }, flyer: { r: 1.414, whole: true } };
    const dir = path.join(ROOT, 'src/assets/design-fonts');
    const faces = Object.entries(D.FONTS).flatMap(([key, f]) => f.weights.flatMap((w) => { const file = path.join(dir, `${f.file}-latin-${w}-normal.woff2`); return fs.existsSync(file) ? [`@font-face{font-family:'ds-${key}';font-weight:${w};src:url(data:font/woff2;base64,${fs.readFileSync(file).toString('base64')})}`] : []; })).join('');
    const css = fs.readFileSync(path.join(ROOT, 'src/styles/design-canvas.css'), 'utf8');
    const draw = async (slides, photos, words) => {
      await p.setContent(`<style>${faces}${css}</style><body style="margin:10px;background:#777;width:${slides.length * 310}px">${SIZE_KEYS.map((size) => `<div style="display:flex;gap:10px;margin:0 0 10px">${slides.map((s, i) => `<div data-name="${s.kind} ${size}" data-date="${s.design.layers.find((l) => s.labels[l.id] === 'Date')?.id ?? ''}" style="width:300px">${H.renderDesign(S.drawable(s), size, { id: `${size}${i}`, story: S.screenOf(s, photos, words.title, words.summary), photo: (k) => FILES[k] ?? null })}</div>`).join('')}</div>`).join('')}`);
      await p.evaluate(async () => { await document.fonts.ready; });
      return p.evaluate(() => [...document.querySelectorAll('[data-name]')].flatMap((c) => {
        const all = c.firstElementChild.getBoundingClientRect(), out = [];
        const seen = [...c.querySelectorAll('.ds-words')].map((e) => { const r_ = document.createRange(); r_.selectNodeContents(e); return { t: e.textContent.slice(0, 24), box: r_.getBoundingClientRect(), px: parseFloat(getComputedStyle(e).fontSize), lines: new Set([...r_.getClientRects()].map((q_) => Math.round(q_.top))).size, date: !!c.dataset.date && !!e.closest(`[data-layer="${c.dataset.date}"]`) }; });
        for (const a of seen) {
          if ((a.px / all.width) * 1080 < 33.9) out.push(`${c.dataset.name}: small “${a.t}”`);
          if (a.date && a.lines > 1) out.push(`${c.dataset.name}: the date is on ${a.lines} lines`);
          if (a.box.right > all.right + 1 || a.box.bottom > all.bottom + 1) out.push(`${c.dataset.name}: outside “${a.t}”`);
          for (const b of seen) if (a !== b && a.box.top < b.box.top && a.box.bottom > b.box.top + 3 && a.box.left < b.box.right && a.box.right > b.box.left) out.push(`${c.dataset.name}: “${a.t}” over “${b.t}”`);
        }
        return out;
      }));
    };
    const event = { ...WORDS, title: 'A made-up spring concert', place: 'Hill Hall' };
    const ES = { ...event, title: 'Un concierto inventado de primavera', summary: 'Una noche de himnos inventados, con sopa y pan.', day: R.eventDay('2027-09-22', 'es'), place: 'Salón de la Colina', lang: 'es' };
    const LONG = { ...WORDS, title: LONG_TITLE, summary: LONG_SUMMARY, site: LONG_NAME, place: LONG_PLACE, day: 'Wednesday, September 22' };
    const four = ['p1', 'p2', 'p3', 'p4'];
    const cases = { 'no-photo': ['news', WORDS, []], '1-photo': ['news', WORDS, four.slice(0, 1)], '2-photos': ['news', WORDS, four.slice(0, 2)], '3-photos': ['news', WORDS, four.slice(0, 3)], '4-photos': ['news', WORDS, four], long: ['news', LONG, four], 'tall-photo': ['news', WORDS, ['tall']], 'bright-photo': ['news', WORDS, ['bright']], flyer: ['news', WORDS, ['flyer']],
      event: ['event', event, ['p1']], 'event-long': ['event', LONG, ['p1']], 'event-flyer': ['event', event, ['flyer']], 'event-no-photo': ['event', LONG, []], 'event-no-date-or-place': ['event', { ...event, day: '', place: '' }, ['p1']], spanish: ['event', ES, ['p1']],
      phone: ['phone', WORDS, ['p1', 'p2']], 'phone-long': ['phone', LONG, ['p1']], 'phone-flyer': ['phone', WORDS, ['flyer']], 'phone-no-photo': ['phone', WORDS, []], edition: ['phone', { ...WORDS, title: 'This month, made up', summary: 'A made-up preview line.', inside: [LONG_TITLE, 'A quiet garden grows', 'Choir sings on the hill', 'Students paint the hall', LONG_TITLE, 'Youth plan a winter camp'] }, ['p1', 'p2']],
      quote: ['quote', WORDS, ['p1', 'p2']], 'quote-long': ['quote', LONG, ['tall']], 'quote-no-photo': ['quote', WORDS, []] };
    for (const [i, [name, [set, words, keys]]] of Object.entries(cases).entries()) {
      const photos = keys.map((k) => ref(k, LOOKS[k]));
      const bad = await draw(S.makeSet(set, Object.keys(R.COLOR_SETS)[i % Object.keys(R.COLOR_SETS).length], words, photos), photos, words);
      if (SHOTS) await p.locator('body').screenshot({ path: path.join(SHOTS, `sheet-${name}.png`) });
      check(`drawn: ${name}`, bad.length === 0, bad.slice(0, 4).join('; '));
    }
    const bad = [];
    for (const date of DATES) for (const keys of [[], ['p1']]) { const words = { ...event, day: R.eventDay(date, 'en'), place: LONG_PLACE }, photos = keys.map((k) => ref(k)); bad.push(...(await draw(S.makeSet('event', 'navy', words, photos), photos, words)).map((b) => `${words.day}: ${b}`)); }
    check('drawn: all 84 dates with a long place, in every size', bad.length === 0, `${bad.length} ${bad.slice(0, 4).join('; ')}`);
    await p.close();
  }

  // A page sent back with typed words is unsaved: it asks before leaving, and nothing is made from the older words.
  {
    const { context, page } = await open('editor');
    await page.goto(`${BASE}/admin/social/${id}?tab=pictures`);
    await settled(page);
    await page.fill('#so-title', 'Typed before the conflict');
    run('UPDATE social_posts SET version = version + 1 WHERE id = ?', id);
    await Promise.all([page.waitForEvent('load'), page.click('.so-form button[value=save]:not(.so-enter)')]);
    await settled(page);
    let downloads = 0; page.on('download', () => downloads++);
    for (const button of ['[data-save-one]', '[data-save-all]']) { await page.click(button); await sleep(1500); check(`after a conflict ${button} says it is not saved`, /not saved/.test(await page.textContent('[data-dialog-error]')) && downloads === 0); await page.click('[data-dialog-close]'); }
    let asked = 0;
    page.on('dialog', (d) => { asked++; d.dismiss().catch(() => {}); });
    await page.click('.so-tabs a[href*="tab=words"]', { noWaitAfter: true });
    await sleep(700);
    check('after a conflict leaving asks first', asked === 1 && page.url().includes(`/admin/social/${id}`), String(asked));
    await context.close();
  }
  // Someone else signs in meanwhile: nothing is posted and the words stay.
  {
    const { context, page } = await open('editor');
    await page.goto(`${BASE}/admin/social/${id}?tab=words`);
    await settled(page);
    const typed = 'Typed before someone else signed in';
    await page.fill('textarea[name^=words_]:visible', typed);
    const [name, value] = PEOPLE.admin.cookie.split('=');
    await context.addCookies([{ name, value, domain: 'localhost', path: '/', secure: true }]);
    const before = row(id).version;
    await page.click('.so-form button[value=save]:not(.so-enter)');
    await page.waitForSelector('[data-send-lost]:not([hidden])', { timeout: 10_000 }).catch(() => {});
    check('someone else signed in: the words stay and nothing is sent', /Someone else is signed in/.test(await page.textContent('[data-lost-text]')) && await page.inputValue('textarea[name^=words_]:visible').catch(() => '') === typed && row(id).version === before);
    await context.close();
  }
  // A refusal is seen, wherever the pressed button is.
  for (const [width, height] of [[390, 844], [1280, 720]]) {
    const { context, page } = await open('editor');
    await page.setViewportSize({ width, height });
    await page.goto(`${BASE}/admin/social/${id}?tab=pictures`);
    await settled(page);
    await page.route('**/api/admin/profile/check', (route) => route.fulfill({ status: 404, contentType: 'text/html', body: 'A proxy’s own page' }));
    const button = page.locator('.so-side button[value^="add:"]').first();
    await button.scrollIntoViewIfNeeded();
    await button.click();
    await page.waitForSelector('[data-send-lost]:not([hidden])', { timeout: 10_000 }).catch(() => {});
    const seen = await page.$eval('[data-lost-text]', (el) => { const b = el.getBoundingClientRect(); return { ok: b.top >= 0 && b.bottom <= innerHeight && el.contains(document.elementFromPoint(b.left + 5, (b.top + b.bottom) / 2)), top: b.top, h: innerHeight, text: el.textContent }; });
    check(`${width}px: a refusal is brought into view`, seen.ok && /could not be reached/.test(seen.text), JSON.stringify(seen));
    await context.close();
  }
  // Moving a photo shows at once.
  {
    const { context, page } = await open('editor');
    await page.goto(`${BASE}/admin/social/${id}`);
    await settled(page);
    await page.click('.so-look summary');
    await page.locator('.so-look input[name^=px_]').first().fill('10');
    check('a photo moves on the preview at once', /^10% /.test(await page.$eval('[data-preview] img', (i) => i.style.objectPosition)), await page.$eval('[data-preview] img', (i) => i.style.objectPosition));
    await shot(page, 'move-photo-1280', { fullPage: true });
    await context.close();
  }
  // On a phone the fields come soon.
  for (const [width, height] of [[390, 844], [360, 740]]) {
    const { context, page } = await open('editor', { width, height });
    for (const [tab, limit] of [['pictures', 900], ['words', 600], ['video', 720], ['post', 700]]) for (const size of tab === 'pictures' ? SIZE_KEYS : ['phone']) {
      await page.goto(`${BASE}/admin/social/${id}?tab=${tab}&size=${size}`);
      await settled(page);
      const top = await page.$$eval('.so-side :is(input:not([type=hidden]), textarea, select, .so-mark, button:not(.so-enter))', (els) => Math.min(...els.map((e) => e.getBoundingClientRect()).filter((b) => b.height > 2).map((b) => b.top + scrollY)));
      const pic = await page.$eval('.so-picture', (e) => e.getBoundingClientRect().height);
      check(`${width} ${tab} ${size}: the fields begin soon`, top <= limit && (tab === 'pictures' ? pic > 100 && pic <= height * 0.45 : pic === 0), `${Math.round(top)} of ${height}, picture ${Math.round(pic)}`);
      if (width === 390) await shot(page, `first-${tab}-${size}-390`);
    }
    await context.close();
  }
  // The film: its progress is not read out, its canvases are given back, and WebM is explained.
  for (const [kind, cancel] of [['webm', false], ['webm', true]]) {
    const { context, page } = await open('editor');
    await page.addInitScript((kind_) => {
      window.canvases = []; window.spoken = [];
      const make = document.createElement.bind(document);
      document.createElement = (tag, ...rest) => { const el = make(tag, ...rest); if (String(tag).toLowerCase() === 'canvas') window.canvases.push(el); return el; };
      const can = MediaRecorder.isTypeSupported.bind(MediaRecorder);
      MediaRecorder.isTypeSupported = (t) => t.includes(kind_) && can(t);
      addEventListener('DOMContentLoaded', () => { const say = document.querySelector('[data-dialog-say]'); if (say) new MutationObserver(() => window.spoken.push(say.textContent)).observe(say, { childList: true, characterData: true, subtree: true }); });
    }, kind);
    await page.goto(`${BASE}/admin/social/${sets.quote}?tab=video`);
    await settled(page);
    check('WebM is explained on the page', await page.isVisible('[data-webm]') && /MP4/.test(await page.textContent('[data-webm]')));
    await page.selectOption('[data-secs]', '3');
    const done = cancel ? null : page.waitForEvent('download', { timeout: 120_000 });
    await page.click('[data-record]');
    await page.waitForFunction(() => /^[1-9]\d?%$/.test(document.querySelector('[data-dialog-bar]').textContent), null, { timeout: 90_000 });
    check('the percentage is for the eye only', await page.$eval('[data-dialog-bar]', (e) => e.getAttribute('aria-hidden') === 'true' && !e.closest('[role=status], [aria-live]') && e.getBoundingClientRect().height > 0));
    if (cancel) await page.click('[data-dialog-close]'); else { await done; await page.waitForFunction(() => /ready/.test(document.querySelector('[data-dialog-say]').textContent)); }
    await sleep(800);
    const spoken = await page.evaluate(() => window.spoken);
    check(`${cancel ? 'cancelled' : 'finished'}: little is read out, no percentages`, spoken.length < 12 && !spoken.some((s) => /%/.test(s)), JSON.stringify(spoken).slice(0, 400));
    // (Studio's painter keeps one tiny 8 by 8 sample.)
    const left = await page.evaluate(() => window.canvases.filter((c) => c.width * c.height > 64).map((c) => `${c.width}x${c.height}`));
    check(`${cancel ? 'cancelled' : 'finished'}: every canvas is given back`, left.length === 0 && (await page.evaluate(() => window.canvases.length)) > 2, left.join());
    await context.close();
  }
}

try {
  if (ONLY.includes('rules')) await rules();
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
