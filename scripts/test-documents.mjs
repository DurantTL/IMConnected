#!/usr/bin/env node
// Documents and the podcast feed (issue #310), end to end against the built server with a throwaway DATA_DIR and made-up
// data. npm run build first.
// [PORT=39100] [MAIN_DIR=<built previous release>] [PLAYWRIGHT_ROOT=<folder>] [CHROMIUM_PATH=<binary>] [SHOTS=<folder>] node scripts/test-documents.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { inflateSync, crc32, deflateSync } from 'node:zlib';
import { openDatabase } from '../src/lib/db/db-core.mjs';
import { distSnapshot } from './dist-snapshot.mjs';
import { cleanPdf } from '../src/lib/pdf-clean.mjs';
import { parseEpisode, readDocument, readEpisode, typeProblem } from '../src/lib/content-types.ts';
import { findPlaywright } from './test-browser.mjs';

const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 39100);
const BASE = `http://localhost:${PORT}`;
const MAIN_DIR = process.env.MAIN_DIR ? path.resolve(process.env.MAIN_DIR) : '';
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-documents-'));
let passed = 0, fails = 0, server;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) passed++; else fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + String(extra).slice(0, 600)}`); };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (v) => createHash('sha256').update(v).digest('hex');

const env = () => ({ ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: scratch, SITE_URL: BASE, AUTH_SECRET: 'synthetic-documents-auth-' + 'x'.repeat(40),
  RESEND_API_KEY: '', EMAIL_API_URL: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', TURNSTILE_SECRET_KEY: '', AGENT_API_TOKEN: '', PUBLISH_TOKEN: '' });
const entries = new Map();
const entry = (root) => { if (!entries.has(root)) entries.set(root, root === ROOT ? distSnapshot(ROOT) : path.join(root, 'dist/server/entry.mjs')); return entries.get(root); };
async function start(root = ROOT) {
  server = spawn(process.execPath, [entry(root)], { cwd: root, env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(String(d))); server.stderr.on('data', (d) => logs.push(String(d)));
  for (let i = 0; i < 150; i++) { try { if ((await fetch(BASE + '/admin/login')).status === 200) return; } catch { /* starting */ } await delay(100); }
  throw new Error('server did not start: ' + logs.join('').slice(-2000));
}
const stop = async () => { if (server && server.exitCode === null && server.signalCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); } };

const db = () => { const d = openDatabase(scratch); d.exec('PRAGMA busy_timeout = 5000'); return d; };
const q = (sql, ...a) => { const d = db(); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
const one = (sql, ...a) => q(sql, ...a)[0];
const run = (sql, ...a) => { const d = db(); try { return d.prepare(sql).run(...a); } finally { d.close(); } };

const people = {};
function person(key, role = 'editor', roleId = null) {
  const now = Date.now();
  const id = Number(run('INSERT INTO users(email,name,role,status,created_at,updated_at) VALUES(?,?,?,?,?,?)', `documents-${key}@example.invalid`, `Synthetic ${key}`, role, 'active', now, now).lastInsertRowid);
  if (roleId) run('UPDATE users SET access = ?, role_id = NULL WHERE id = ?', roleId, id);
  const token = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)', sha(token), id, now, now, now + 6 * 3600_000);
  people[key] = { id, token, cookie: `__Host-imc_session=${token}` };
}
const get = async (url, as, headers = {}, method = 'GET') => {
  const r = await fetch(BASE + url, { method, redirect: 'manual', headers: { ...(as ? { Cookie: as.cookie } : {}), ...headers } });
  const bytes = Buffer.from(await r.arrayBuffer());
  return { status: r.status, bytes, text: bytes.toString('utf8'), headers: r.headers, location: r.headers.get('location') ?? '' };
};
async function post(url, form, as, headers = {}) {
  let body = form;
  if (!(form instanceof FormData)) { body = new FormData(); for (const [k, v] of Object.entries(form)) for (const x of Array.isArray(v) ? v : [v]) body.append(k, x instanceof Blob ? x : String(x)); }
  const r = await fetch(BASE + url, { method: 'POST', redirect: 'manual', headers: { Origin: BASE, ...(as ? { Cookie: as.cookie } : {}), ...headers }, body });
  return { status: r.status, text: await r.text(), location: r.headers.get('location') ?? '' };
}
const feed = async () => JSON.parse((await get('/stories.json')).text);
const draftRow = (id) => one('SELECT * FROM drafts WHERE id = ?', id);
const storyRow = (slug) => one('SELECT * FROM stories WHERE slug = ?', slug);
const main = (html) => (html.match(/<main[\s\S]*<\/main>/)?.[0] ?? '').replace(/\/_astro\/[\w.-]+/g, '/_astro/x').replace(/\s+data-astro-cid-\w+/g, '');
const WORDS = 'Members of a made-up congregation met for a made-up afternoon of service, sorting boxes, sharing a meal and singing together. A second invented sentence keeps the story going.';
const text = (id = 't1') => ({ id, type: 'text', text: WORDS });

const save = (id, fields, as = people.admin) => {
  const d = draftRow(id);
  const all = { version: d.updated_at, title: d.title, dek: d.dek, author: d.author || 'Synthetic Author', section: d.section || 'news', area: d.area || 'conference', date: d.date, photoLayout: 'one', ...fields };
  if (all.storyBlocks === undefined && all.body === undefined) all.body = d.body;
  return post(`/api/admin/drafts/${id}/save`, all, as);
};
async function newDraft(kind, title, fields = {}, as = people.admin) {
  const r = await post('/api/admin/drafts/new', { kind }, as);
  const id = Number(r.location.split('/').pop());
  assert.ok(id, `new ${kind}: ${r.status} ${r.location}`);
  const s = await save(id, { title, dek: 'A made-up summary.', section: 'news', area: 'conference', date: '2026-06-01', ...fields }, as);
  assert.equal(s.status, 200, `save ${title}: ${s.text}`);
  return id;
}
const publish = (id) => post(`/api/admin/drafts/${id}/publish`, { version: draftRow(id).updated_at }, people.admin);
const published = (r) => r.location.includes('n=published');
async function setFeatures(want) {
  const page = (await get('/admin/features', people.admin)).text;
  const version = /name="version" value="(\d+)"/.exec(page)[1];
  const pageUser = /name="page_user" value="(\d+)"/.exec(page)[1];
  const on = [...page.matchAll(/<input[^>]*name="on"[^>]*>/g)].map((m) => m[0]).filter((t) => /\bchecked\b/.test(t)).map((t) => /value="(\w+)"/.exec(t)[1]);
  const next = new Set(on);
  for (const [key, yes] of Object.entries(want)) yes ? next.add(key) : next.delete(key);
  const r = await post('/admin/features', { version, page_user: pageUser, on: [...next] }, people.admin);
  assert.equal(r.status, 303, `features: ${r.status}`);
}

// ---------- made-up files ----------
/** A small, correct PDF. `extra` are more objects; `info` and `xmp` carry made-up author details. */
function pdf({ words = 'A made-up bulletin', info = true, xmp = true, extra = [], catalog = '', trailer = '' } = {}) {
  const content = `BT /F1 24 Tf 72 700 Td (${words}) Tj ET`;
  const packet = '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><dc:creator>SECRET-XMP-PERSON</dc:creator></x:xmpmeta><?xpacket end="w"?>';
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R${xmp ? ' /Metadata 6 0 R' : ''}${catalog} >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    xmp ? `<< /Type /Metadata /Subtype /XML /Length ${packet.length} >>\nstream\n${packet}\nendstream` : '<< >>',
    info ? '<< /Author (SECRET-INFO-PERSON) /Creator (SECRET-PROGRAM) /CreationDate (D:20260101000000) >>' : '<< >>',
    ...extra,
  ];
  let out = '%PDF-1.7\n';
  const at = [];
  objects.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${info ? ' /Info 7 0 R' : ''}${trailer} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
/** A made-up MP3: `n` silent-shaped frames of 128 kb/s at 44.1 kHz. */
const mp3 = (n) => Buffer.concat(Array.from({ length: n }, () => { const f = Buffer.alloc(417); f.writeUInt32BE(0xfffb9064, 0); return f; }));
let shade = 30;
function png(width, height) {
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body) >>> 0, body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  shade += 37;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, shade % 200 + 30)]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array(height).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}


async function upload(id, bytes, as = people.admin, more = {}, headers = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries({ version: draftRow(id)?.updated_at ?? 0, ...more })) form.set(k, String(v));
  form.set('document', new Blob([bytes], { type: 'application/x-nonsense' }), 'whatever.exe');
  return post(`/api/admin/drafts/${id}/document`, form, as, headers);
}
async function addRecording(id, frames, fields = {}) {
  const form = new FormData();
  form.set('audio', new Blob([mp3(frames)]), 'made-up.mp3');
  for (const [k, v] of Object.entries({ version: draftRow(id).updated_at, audio_title: 'A made-up episode', audio_transcript: 'Invented words.', ...fields })) form.set(k, String(v));
  const r = await post(`/api/admin/drafts/${id}/audio`, form, people.admin, { Accept: 'text/html' });
  assert.match(r.location, /n=audio_added/, r.location);
}

// ---------- the cleaner ----------
function units() {
  const source = pdf();
  const cleaned = cleanPdf(source);
  check('author details are gone from the Info dictionary and the XMP, and the size is the same', source.includes('SECRET-INFO-PERSON') && !cleaned.includes('SECRET') && cleaned.length === source.length && cleaned.includes('A made-up bulletin'));
  check('cleaning a clean file changes nothing', cleanPdf(cleaned).equals(cleaned));
  const reason = (bytes) => { const t = performance.now(); try { cleanPdf(bytes); return { why: 'accepted', ms: performance.now() - t }; } catch (e) { return { why: e.reason ?? String(e), ms: performance.now() - t }; } };
  const stream = (dict, data) => Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, Buffer.from('\nendstream')]).toString('latin1');
  const script = '<</S/JavaScript/JS(app.alert(1))>>';
  const oddStream = (after) => `<</Type/ObjStm/N 1/First 4/Length 60>>stream${after}5 0 (<</JavaScript<</S/JavaScript/JS(app.alert(1))>>>>)\nendstream`;
  const cases = [
    ['not a PDF', Buffer.from('PK\u0003\u0004 a made-up zip'), 'pdf'],
    ['a PDF header only', Buffer.from('%PDF-1.7\nhello\n%%EOF\n'), 'damaged'],
    ['encrypted', pdf({ trailer: ' /Encrypt 9 0 R' }), 'encrypted'],
    ['JavaScript', pdf({ extra: ['<< /S /JavaScript /JS (app.alert\\(1\\)) >>'] }), 'script'],
    ['JavaScript with a disguised name', pdf({ extra: ['<< /S /J#61vaScript >>'] }), 'script'],
    ['a launch action', pdf({ extra: ['<< /S /Launch /F (cmd.exe) >>'] }), 'script'],
    ['an embedded file', pdf({ extra: ['<< /Type /Filespec /EF << /F 9 0 R >> >>'] }), 'attachment'],
    ['JavaScript inside a compressed object stream', pdf({ extra: [stream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', deflateSync('9 0 << /S /JavaScript >>'))] }), 'script'],
    ['author details in a compressed part with no room to spare', pdf({ info: false, extra: [stream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', deflateSync('9 0 << /Author (SECRET) /Producer (x) >>'))] }), 'details'],
    ['a decompression bomb', pdf({ extra: [stream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', deflateSync(Buffer.alloc(200 * 1024 * 1024)))] }), 'complex'],
    ['100,000 nested arrays', pdf({ extra: ['['.repeat(100_000) + ']'.repeat(100_000)] }), 'complex'],
    ['100,000 nested dictionaries', pdf({ extra: ['<</A '.repeat(100_000) + '>>'.repeat(100_000)] }), 'complex'],
    ['four million names', pdf({ extra: ['[' + '/a '.repeat(4_000_000) + ']'] }), 'complex'],
    ['200,000 objects', pdf({ extra: Array(200_000).fill('<< >>') }), 'complex'],
    ['a million words "obj"', pdf({ extra: ['(' + ' obj'.repeat(1_000_000) + ')'] }), 'accepted'],
    ['text after the word stream', pdf({ extra: [oddStream(' 7 0 \n')] }), 'damaged'],
    ['a space after the word stream of a packed part', pdf({ extra: [oddStream(' \n')] }), 'damaged'],
    ['a lone return after the word stream of a packed part', pdf({ extra: [oddStream('\r')] }), 'damaged'],
    ['an object header beside the word stream', pdf({ extra: [`<</Length 3>>stream 9 0 obj\nabc\nendstream`] }), 'damaged'],
    ['a packed list whose last number runs on', pdf({ extra: [stream('/Type/ObjStm/N 1/First 4', Buffer.from('9 002(<</S/JavaScript>>)'))] }), 'damaged'],
    ['two packed objects in one place', pdf({ extra: [stream('/Type/ObjStm/N 2/First 8/Filter/FlateDecode', deflateSync(`5 0 6 0 <</Title(SECRET)>>${' '.repeat(80)}`))] }), 'damaged'],
    ['a script link behind a lot of padding', pdf({ extra: [`<</S/URI/URI(${'\\\n'.repeat(900)}javascript:alert)>>`] }), 'script'],
    ['a script behind a count in a comment', pdf({ extra: [stream('/Type/ObjStm%/N 0 /First 0\n/N 1/First 4/Filter/FlateDecode', deflateSync(`9 0 ${script}`))] }), 'script'],
    ['a script behind a count in an array', pdf({ extra: [stream('/Type/ObjStm/Zz[/N 0 /First 0]/N 1/First 4/Filter/FlateDecode', deflateSync(`9 0 ${script}`))] }), 'script'],
    ['two counts', pdf({ extra: [stream('/Type/ObjStm/N 0/N 1/First 4/Filter/FlateDecode', deflateSync(`9 0 ${script}`))] }), 'damaged'],
    ['a count of none beside an object', pdf({ extra: [stream('/Type/ObjStm/N 0/First 0/Filter/FlateDecode', deflateSync(`9 0 ${script}`))] }), 'damaged'],
    ['an object hidden in a hex string', pdf({ extra: [`<</A <9 0 obj ${script}>>>`] }), 'damaged'],
    ['an object hidden in a string', pdf({ extra: [`(9 0obj ${script}endobj)`] }), 'damaged'],
    ['an object header split by comments in a string', pdf({ extra: ['(9%\n0%\nobj<<>>endobj)'] }), 'damaged'],
    ['an object header split by comments in a stream', pdf({ extra: [stream('', Buffer.from('9%a\n0%b\nobj<<>>endobj'))] }), 'damaged'],
    ['a link that is a script', pdf({ extra: ['<</S/URI/URI(java\\163cript:alert)>>'] }), 'script'],
    ['a link that is a script, kept apart', pdf({ extra: ['<</S/URI/URI 9 0 R>>', '<6a6176617363726970743a61>'] }), 'script'],
    ['a link to a file elsewhere', pdf({ extra: ['<</S/GoToR/F(other.pdf)>>'] }), 'script'],
    ['words after the end', Buffer.concat([pdf(), Buffer.from('SECRET')]), 'damaged'],
    ['a name of 14 MB', pdf({ extra: ['/' + '#41'.repeat(4_700_000)] }), 'complex'],
    ['100 packed objects that are each a comment to the end', pdf({ extra: [stream('/Type/ObjStm/N 100/First 800/Filter/FlateDecode', deflateSync(Array.from({ length: 100 }, (_, i) => `${i + 10} ${i}`).join(' ').padEnd(800) + '%'.repeat(100) + 'x'.repeat(7_500_000)))] }), 'accepted'],
  ];
  for (const [label, bytes, want] of cases) {
    const got = reason(bytes);
    check(`${want === 'accepted' ? 'read' : 'refused'}: ${label}`, got.why === want, `${got.why} (wanted ${want})`);
    // It runs in a worker with 15 seconds, so this only catches a step that grows faster than the file.
    check(`quickly: ${label} (${got.ms.toFixed(0)} ms)`, got.ms < 1500, got.ms);
  }
  // Details in a compressed part, as Word and InDesign write them: gone, and nothing has moved.
  const packed = Array.from({ length: 40 }, (_, i) => `<</Type/Font/Subtype/Type1/BaseFont/Made-Up-${i * 7919}/Width ${i * 104729}>>`);
  packed.push('<</Author 60 0 R/Creator(SECRET program)/CreationDate(D:2026)>>', '(SECRET Person of a made-up place)');
  let head = '', at = 0;
  packed.forEach((o, i) => { head += `${i + 19} ${at} `; at += o.length + 1; });
  let fitted = 0;
  for (let i = 0; i < 60; i++) {
    const text = `${head}${packed.join(' ')}`.replace('made-up place', `made-up place ${'abcdefghij'.repeat(6).slice(0, i)}`);
    const file = pdf({ info: false, extra: [stream(`/Type/ObjStm/N ${packed.length}/First ${head.length}/Filter/FlateDecode`, deflateSync(text, { level: 6 }))] });
    let out;
    try { out = cleanPdf(file); } catch { continue; }
    const from = out.indexOf('stream\n', out.indexOf('/ObjStm')) + 7;
    const inside = inflateSync(out.subarray(from)).toString('latin1');
    if (out.length === file.length && !inside.includes('SECRET') && inside.length === text.length && inside.startsWith(head) && inside.includes('Made-Up-7919') && cleanPdf(out).equals(out)) fitted++;
  }
  check(`details in a compressed part are removed in place (${fitted} of 60 sizes)`, fitted === 60);
  const gone = (label, file) => { let out; try { out = cleanPdf(file); } catch (e) { out = Buffer.from(`SECRET ${e.reason}`); } check(`gone: ${label}`, file.includes('SECRET') && !out.includes('SECRET') && out.length === file.length, out.toString('latin1').slice(0, 60)); };
  gone('an author kept apart behind a comment', pdf({ info: false, xmp: false, trailer: ' /Info 8 0 R', extra: ['<</Author 9 0 R>>', '%c\n(SECRET)'] }));
  gone('an author in an array', pdf({ info: false, xmp: false, trailer: ' /Info 8 0 R', extra: ['<</Author 9 0 R>>', '[(SECRET)]'] }));
  gone('details behind another step', pdf({ info: false, xmp: false, trailer: ' /Info 8 0 R', extra: ['9 0 R', '<</Author(SECRET)>>'] }));
  gone('details nothing points at', pdf({ info: false, xmp: false, extra: ['<</Author(SECRET)/Title(SECRET)>>'] }));
  gone('a comment in the code', pdf({ info: false, xmp: false, extra: ['<<>> %Author: SECRET'] }));
  for (const [label, extra] of [['page words that look like XMP', stream('', Buffer.from('BT (<?xpacket) Tj (kept) Tj ET'))], ['words about objects and JavaScript', '<</Alt(The annual obj list, an object. JavaScript: an introduction)>>'], ['a page whose data starts after a space', '<</Length 3>>stream \nabc\nendstream']]) {
    const file = pdf({ info: false, xmp: false, extra: [extra] });
    check(`left as it is: ${label}`, reason(file).why === 'accepted' && cleanPdf(file).equals(file));
  }
  for (const tail of [' ', '\0\0\0', '\x1a', ' \r\n']) { const file = Buffer.concat([Buffer.from(pdf().toString('latin1').trimEnd(), 'latin1'), Buffer.from(tail)]); check(`harmless padding after the end is fine (${JSON.stringify(tail)})`, reason(file).why === 'accepted', reason(file).why); }
  // Every way of writing an object's header that some program reads, in a string, a hex-free stream and a comment.
  for (const odd of ['\x80', '\xff']) for (const extra of [`<</JavaScript${odd}<<>>>>`, `<</S${odd}/JavaScript>>`, `<</Type${odd}/Launch>>`]) check(`a name ending in an odd byte is refused (${odd.charCodeAt(0)}, ${extra.slice(2, 12).replace(/[^\w/]/g, '')})`, reason(pdf({ extra: [extra] })).why === 'damaged');
  const long = 'x'.repeat(1100);
  for (const head of ['5 0 obj', '5 0obj', '5 0 %1\nobj', '5 0 %x1\nobj', '5 0%12\nobj', `5 0 %${long}\nobj`, `5 %${long}\n0 obj`, '5 0. obj', '5. 0 obj', '5 +0 obj', '5 -0 obj', '5\x000\f\tobj', '5 0 %a\r\r%b\r\n obj', '5\x800\x80obj\x80', '5 0 obj\xff', '5\xff0\xffobj\xff']) {
    for (const [where, extra] of [['a string', `(${head}<<>>)`], ['a stream', stream('', Buffer.from(`${head}<<>>`, 'latin1'))]]) {
      const got = reason(pdf({ extra: [extra] }));
      check(`no header hides in ${where}: ${JSON.stringify(head).slice(0, 30)}`, got.why === 'damaged', got.why);
    }
  }
  const big = pdf({ extra: [stream('', randomBytes(14 * 1024 * 1024))] });
  const ok = reason(big);
  check(`an ordinary 14 MB file is cleaned quickly (${ok.ms.toFixed(0)} ms)`, ok.why === 'accepted' && ok.ms < 1500, ok.why);
  check('stored values are read strictly', readDocument('{"file":"../x.pdf","bytes":1}') === null && readDocument(`{"file":"${'a'.repeat(64)}.pdf","bytes":5}`).bytes === 5 && readEpisode('nonsense') === null);
  check('episode numbers: blank is none, a length is minutes:seconds', parseEpisode('', '', '') === null && parseEpisode('2', '7', '42:10').seconds === 2530 && (() => { try { parseEpisode('two', '', ''); return false; } catch { return true; } })());
  check('a document item needs its PDF', typeProblem('document', { blocks: [], photos: 0, live: null }) === 'document_type_missing');
}

async function documents() {
  await get('/');
  for (let i = 0; i < 300 && !one("SELECT 1 AS x FROM app_state WHERE key = 'git_adopted_at'"); i++) await delay(200);

  check('a new document is refused while the type is off', (await post('/api/admin/drafts/new', { kind: 'document' }, people.admin)).location.includes('e=feature_off'));
  check('the podcast feed is a plain 404 while off', (await get('/podcast.xml')).text === 'Not found' && (await get('/podcast.xml')).status === 404);
  const offMenu = (await get('/admin/settings', people.admin)).text;
  check('its settings screen is not listed while off', !offMenu.includes('/admin/podcast'));
  const plain = await newDraft('story', 'A made-up plain story', { storyBlocks: JSON.stringify([text()]) });
  check('a plain story publishes', published(await publish(plain)));
  const plainSlug = draftRow(plain).slug;
  const spare = await newDraft('story', 'A made-up spare draft', { storyBlocks: JSON.stringify([text()]) });
  const offUpload = await upload(spare, pdf());
  check('a PDF is refused while documents are off', offUpload.location.includes('e=feature_off') && !draftRow(spare).document, offUpload.status + offUpload.location);
  const picture = async () => ({ story: main((await get(`/stories/${plainSlug}/`)).text), home: main((await get('/')).text), feed: JSON.stringify((await feed()).stories), rss: (await get('/rss.xml')).text });
  const before = await picture();
  await setFeatures({ documents: true });
  check('a site with no documents renders the same with the type on', JSON.stringify(before) === JSON.stringify(await picture()));

  const id = await newDraft('document', 'A made-up bulletin', { body: '' });
  check('a document item is stored as one', draftRow(id).content_type === 'document');
  const refused = await publish(id);
  check('without its PDF it cannot be published', refused.location.includes('e=document_type_missing'), refused.location);
  const at = new Date(Date.now() + 86400_000).toISOString().slice(0, 16);
  const sched = await post(`/api/admin/drafts/${id}/schedule`, { version: draftRow(id).updated_at, publishAt: at }, people.admin);
  check('or scheduled', !draftRow(id).publish_at, sched.location);

  check('no upload without signing in', [303, 401, 403].includes((await upload(id, pdf(), null)).status) && !draftRow(id).document);
  person('writer', 'editor', 'contributor');
  check('a contributor cannot reach someone else’s draft', (await upload(id, pdf(), people.writer)).status === 404 && !draftRow(id).document);
  check('another origin is refused', (await upload(id, pdf(), people.admin, {}, { Origin: 'https://example.org' })).status === 403 && !draftRow(id).document);
  check('an old version is refused', (await upload(id, pdf(), people.admin, { version: 1 })).location.includes('e=conflict') && !draftRow(id).document);
  check('a page opened by someone else is refused', (await upload(id, pdf(), people.admin, { page_user: people.writer.id })).location.includes('e=other_user') && !draftRow(id).document);
  for (const [label, bytes, code] of [['not a PDF', png(10, 10), 'document_pdf'], ['encrypted', pdf({ trailer: ' /Encrypt 9 0 R' }), 'document_encrypted'], ['with a script', pdf({ extra: ['<< /S /JavaScript >>'] }), 'document_script']]) {
    const r = await upload(id, bytes);
    check(`refused with a plain reason: ${label}`, r.location.includes(`e=${code}`), r.location);
  }
  check('16 MB is refused', (await upload(id, Buffer.concat([pdf(), Buffer.alloc(16 * 1024 * 1024)]))).location.includes('e=document_big'));
  const folder = path.join(scratch, 'uploads', 'documents');
  check('nothing refused is kept', !fs.existsSync(folder) || fs.readdirSync(folder).length === 0);

  // A file made to take long: the site goes on answering meanwhile.
  const slow = pdf({ extra: [`[${`/${'#41'.repeat(8)}`.repeat(300_000)}]`] });
  let answered = 0, longest = 0, waiting = true;
  const asking = (async () => { while (waiting) { const t = performance.now(); await get('/robots-made-up'); longest = Math.max(longest, performance.now() - t); answered++; } })();
  await upload(id, slow);
  waiting = false;
  await asking;
  check(`others are answered while a slow PDF is checked (${answered} answers, longest ${longest.toFixed(0)} ms)`, answered > 5 && longest < 300);
  const first = pdf({ words: 'The first made-up bulletin' });
  const sent = await upload(id, first);
  const stored = readDocument(draftRow(id).document);
  check('a PDF is uploaded by a plain form, whatever its name and type', sent.location.includes('n=document_added') && stored?.bytes === first.length, sent.status + ' ' + sent.location + sent.text);
  const onDisk = fs.readFileSync(path.join(folder, stored.file));
  check('the stored file has no author details', !onDisk.includes('SECRET') && sha(onDisk) === stored.file.slice(0, 64));
  const draftSrc = `/api/admin/drafts/${id}/document?file=${stored.file}`;
  const admin = await get(draftSrc, people.admin);
  check('the dashboard sends it, safely', admin.status === 200 && admin.headers.get('content-type') === 'application/pdf' && admin.headers.get('content-security-policy') === "default-src 'none'; sandbox" && admin.headers.get('x-content-type-options') === 'nosniff');
  check('nobody else gets the draft’s file', (await get(draftSrc)).status !== 200 && (await get(draftSrc, people.writer)).status === 404);
  const slugGuess = draftRow(id).slug || 'a-made-up-bulletin';
  check('it has no public address', (await get(`/media/stories/${slugGuess}/${stored.file}`)).status === 404);
  const editor = await get(`/admin/drafts/${id}`, people.admin);
  check('the editor shows the field and the file', editor.text.includes('</html>') && editor.text.includes('id="f-document"') && editor.text.includes('data-document-file') && !editor.text.includes('/media/stories/'));
  const preview = await post(`/api/admin/drafts/${id}/preview`, { version: draftRow(id).updated_at, title: 'A made-up bulletin', body: '', photoLayout: 'one' }, people.admin);
  check('the preview uses the dashboard’s address', preview.text.includes('/document?file=') && !preview.text.includes('/media/stories/'), preview.text.slice(0, 300));
  run("UPDATE drafts SET review_state = 'submitted', created_by = NULL WHERE id = ?", id); // Review lists only what others sent
  const review = await get(`/admin/review?draft=${id}`, people.admin);
  check('so does Review', review.text.includes('</html>') && review.text.includes('story-document') && !review.text.includes('/media/stories/'), review.status);
  const canvas = await post(`/admin/drafts/${id}/canvas`, { version: draftRow(id).updated_at, title: 'A made-up bulletin', body: '', photoLayout: 'one', section: 'news', date: '2026-06-01' }, people.admin);
  check('and the new editor’s page', canvas.status === 200 && canvas.text.includes('story-document') && !canvas.text.includes('/media/stories/'), canvas.status);

  const ok = await publish(id);
  check('with its PDF it publishes, with no words needed', published(ok), ok.location);
  const slug = draftRow(id).slug;
  const href = `/media/stories/${slug}/${stored.file}`;
  const page = await get(`/stories/${slug}/`);
  check('the page offers Open and Download as plain links, with the size', page.text.includes(`href="${href}"`) && page.text.includes(`href="${href}?download"`) && /PDF, \d+ KB/.test(page.text) && page.text.includes('</html>'));
  const open = await get(href);
  check('Open: the PDF with safe headers', open.status === 200 && open.bytes.equals(onDisk) && open.headers.get('content-type') === 'application/pdf' && open.headers.get('content-security-policy') === "default-src 'none'; sandbox"
    && open.headers.get('x-content-type-options') === 'nosniff' && open.headers.get('content-disposition') === `inline; filename="${slug}.pdf"`, JSON.stringify([...open.headers]));
  check('Download: the same file, saved', (await get(`${href}?download`)).headers.get('content-disposition') === `attachment; filename="${slug}.pdf"`);
  const part = await get(href, null, { Range: 'bytes=0-7' });
  check('a byte range and HEAD work', part.status === 206 && part.text === '%PDF-1.7' && (await get(href, null, {}, 'HEAD')).headers.get('content-length') === String(onDisk.length));
  check('the feed says it is a document', (await feed()).stories.find((s) => s.id === slug)?.contentType === 'document');
  check('Published and Content list it', (await get('/admin/published?kind=document', people.admin)).text.includes('A made-up bulletin') && (await get('/admin/content?type=document', people.admin)).text.includes('A made-up bulletin'));
  check('the storage page counts documents', (await get('/admin/storage', people.admin)).text.includes('Documents'));

  // Replacing it: the old address stops, the new one works once published.
  await post('/api/admin/stories/edit', { slug }, people.admin);
  const second = pdf({ words: 'A corrected made-up bulletin' });
  await upload(id, second);
  const next = readDocument(draftRow(id).document);
  check('before publishing, the site still shows the old file', next.file !== stored.file && (await get(href)).status === 200 && (await get(`/media/stories/${slug}/${next.file}`)).status === 404);
  check('publishing swaps it', published(await publish(id)) && (await get(href)).status === 404 && (await get(`/media/stories/${slug}/${next.file}`)).status === 200);
  const now = `/media/stories/${slug}/${next.file}`;
  await setFeatures({ documents: false });
  check('with documents off the file is not sent', (await get(now)).status === 404 && (await get(`/stories/${slug}/`)).status === 404);
  await setFeatures({ documents: true });
  const un = await post('/api/admin/stories/unpublish', { slug }, people.admin);
  check('unpublishing stops the file', storyRow(slug).status !== 'live' && (await get(now)).status === 404, un.status + un.location);
  await publish(id);
  check('and publishing again brings it back', (await get(now)).status === 200);
  return { id, slug };
}

// ---------- the podcast feed ----------
async function podcast() {
  await setFeatures({ podcastfeed: true });
  check('audio off: still closed', (await get('/podcast.xml')).status === 404 && (await get('/admin/podcast', people.admin)).text.includes('Podcast or audio'));
  await setFeatures({ podcasts: true });
  const empty = await get('/admin/podcast', people.admin);
  check('the screen says what is missing', empty.text.includes('Still needed') && ['Show title', 'Description', 'Picture', 'Category', 'Contact name', 'Contact email'].every((w) => empty.text.includes(`<li>${w}</li>`)) && empty.text.includes('</html>'), empty.status);
  check('an unfinished feed is a 404', (await get('/podcast.xml')).status === 404);
  person('full', 'editor');
  check('only an administrator', (await get('/admin/podcast', people.full)).status === 403 && (await get('/admin/podcast', people.writer)).status === 403 && (await post('/admin/podcast', { version: 0, title: 'x' }, people.full)).status === 403 && !one('SELECT * FROM podcast_settings'));
  const pageUser = people.admin.id;
  const good = { page_user: pageUser, title: 'Made-up Voices & "Stories" <b>', description: 'An invented show.\u0007 Nothing here happened.', language: 'en-us', category: 'Religion & Spirituality|Christianity', contactName: 'Synthetic Contact', contactEmail: 'show@example.invalid' };
  const send = (fields, bytes) => post('/admin/podcast', { version: one('SELECT version FROM podcast_settings')?.version ?? 0, ...good, ...fields, ...(bytes ? { picture: new Blob([bytes]) } : {}) }, people.admin);
  for (const [label, bytes, words] of [['too small', png(600, 600), 'square'], ['not square', png(1500, 1400), 'square'], ['too large', png(3001, 3001), 'square'], ['not a picture', pdf(), 'JPEG or PNG']]) {
    const r = await send({}, bytes);
    check(`a picture ${label} is refused and nothing saved`, r.status === 400 && r.text.includes(words) && !one('SELECT * FROM podcast_settings'), r.status);
  }
  const bad = await send({ category: 'Invented' });
  check('a category off the list is refused', bad.status === 400 && !one('SELECT * FROM podcast_settings'));
  const saved = await send({}, png(1400, 1400));
  check('complete settings are saved', saved.status === 303, saved.status + saved.text.slice(0, 200));
  const old = await send({ version: 0, contactEmail: 'older@example.invalid' }, png(1400, 1400));
  check('an old version is refused, and shows what is saved beside what was typed', old.status === 409 && old.text.includes('value="older@example.invalid"') && /Saved now: <strong>show@example\.invalid/.test(old.text) && (old.text.match(/Saved now:/g) ?? []).length === 1 && old.text.includes('Choose the picture again'), old.text.match(/Saved now:[^/]*/g));
  const audit = one("SELECT detail FROM audit_log WHERE action = 'podcast.update' ORDER BY id DESC");
  check('the audit entry names fields, never values', audit.detail.includes('contactEmail') && !audit.detail.includes('example.invalid') && !audit.detail.includes('Made-up'), audit.detail);

  const none = await get('/podcast.xml');
  check('the feed opens with no episodes', none.status === 200 && !none.text.includes('<item>') && none.headers.get('content-type').startsWith('application/rss+xml'));
  const linked = await newDraft('audio', 'A made-up linked episode', { storyBlocks: JSON.stringify([text(), { id: 'a1', type: 'audio', url: 'https://example.org/made-up.mp3', label: 'Elsewhere' }]) });
  await publish(linked);
  const ep = await newDraft('audio', 'Made-up <episode> & "one"', { storyBlocks: JSON.stringify([text()]) });
  await addRecording(ep, 1200);
  const s = await save(ep, { episodePresent: '1', episodeSeason: '2', episodeNumber: '7', episodeLength: '', storyBlocks: draftRow(ep).story_blocks });
  check('season and number are saved', s.status === 200 && readEpisode(draftRow(ep).episode)?.number === 7, s.text);
  check('nonsense numbers are refused', (await save(ep, { episodePresent: '1', episodeNumber: 'seven' })).status === 400);
  check('a draft is not in the feed', !(await get('/podcast.xml')).text.includes('<item>'));
  check('the recording publishes', published(await publish(ep)));
  const slug = draftRow(ep).slug;
  const xmlText = (await get('/podcast.xml')).text;
  const parsed = spawnSync('python3', ['-I', '-c', `
import sys, json, xml.etree.ElementTree as E, email.utils
r = E.fromstring(sys.stdin.buffer.read()); I = '{http://www.itunes.com/dtds/podcast-1.0.dtd}'; c = r.find('channel')
o = lambda e: None if e is None else (e.text or '')
print(json.dumps({'version': r.get('version'), 'title': o(c.find('title')), 'desc': o(c.find('description')), 'link': o(c.find('link')), 'lang': o(c.find('language')),
 'self': c.find('{http://www.w3.org/2005/Atom}link').attrib, 'image': c.find(I+'image').get('href'), 'category': [c.find(I+'category').get('text'), c.find(I+'category/'+I+'category').get('text')],
 'explicit': o(c.find(I+'explicit')), 'email': o(c.find(I+'owner/'+I+'email')),
 'items': [{'title': o(i.find('title')), 'guid': o(i.find('guid')), 'date': o(i.find('pubDate')), 'ok': bool(email.utils.parsedate_to_datetime(i.find('pubDate').text)), 'enclosure': i.find('enclosure').attrib,
  'season': o(i.find(I+'season')), 'episode': o(i.find(I+'episode')), 'duration': o(i.find(I+'duration'))} for i in c.findall('item')]}))`], { input: xmlText });
  const f = parsed.status === 0 ? JSON.parse(parsed.stdout) : null;
  check('the feed is well-formed XML', !!f, String(parsed.stderr).slice(-400));
  check('the show: escaped, cleaned and absolute', f.version === '2.0' && f.title === good.title && f.desc === 'An invented show. Nothing here happened.' && f.link === `${BASE}/` && f.lang === 'en-us'
    && f.self.rel === 'self' && f.self.href === `${BASE}/podcast.xml` && f.category.join('/') === 'Religion & Spirituality/Christianity' && f.explicit === 'false' && f.email === good.contactEmail, JSON.stringify(f));
  const item = f.items[0];
  check('one episode: the uploaded recording only', f.items.length === 1 && item.title === 'Made-up <episode> & "one"', JSON.stringify(f.items));
  const url = item.enclosure.url.replace(BASE, '');
  const media = await get(url);
  check('the enclosure has the real length and type', url.startsWith(`/media/stories/${slug}/`) && Number(item.enclosure.length) === media.bytes.length && media.bytes.length > 0 && item.enclosure.type === 'audio/mpeg' && media.headers.get('content-type') === 'audio/mpeg');
  const range = await get(url, null, { Range: 'bytes=100-199' });
  check('its address takes byte ranges and HEAD', range.status === 206 && range.bytes.length === 100 && (await get(url, null, {}, 'HEAD')).headers.get('content-length') === item.enclosure.length);
  check('numbers, measured length and date', item.season === '2' && item.episode === '7' && item.duration === '31' && item.ok && item.date.endsWith('+0000'), JSON.stringify(item));
  const art = await get(f.image.replace(BASE, ''));
  check('the picture is served', art.status === 200 && art.headers.get('content-type') === 'image/png');
  await delay(1100);
  await post('/api/admin/stories/edit', { slug }, people.admin);
  await save(ep, { title: 'A retitled made-up episode', storyBlocks: draftRow(ep).story_blocks });
  await publish(ep);
  const again = (await get('/podcast.xml')).text;
  check('an edit is not a new episode: the date stays', again.includes(`<pubDate>${item.date}</pubDate>`), again.match(/<pubDate>.*/)?.[0]);
  check('an edit keeps the guid and the file address', again.includes('A retitled made-up episode') && again.includes(`>${item.guid}</guid>`) && again.includes(item.enclosure.url));
  await post('/api/admin/stories/unpublish', { slug }, people.admin);
  check('an unpublished episode leaves the feed and its file', !(await get('/podcast.xml')).text.includes('<item>') && (await get(url)).status === 404);
  await publish(ep);
  await setFeatures({ podcasts: false });
  check('audio off closes the feed and the file', (await get('/podcast.xml')).status === 404 && (await get(url)).status === 404);
  await setFeatures({ podcasts: true, podcastfeed: false });
  check('feed off: 404, its picture too', (await get('/podcast.xml')).status === 404 && (await get(f.image.replace(BASE, ''))).status === 404 && (await get(url)).status === 200);
  await setFeatures({ podcastfeed: true });
  return { ep, slug };
}

async function screenshots(docSlug) {
  const docId = await newDraft('document', 'A made-up form to sign up', { body: '' });
  await upload(docId, pdf({ words: 'A made-up form' }));
  const root = process.env.PLAYWRIGHT_ROOT;
  if (!root) return console.log('SKIP  browser checks (set PLAYWRIGHT_ROOT)');
  if (!findPlaywright()) return;
  const { chromium } = createRequire(path.join(root, 'x.js'))('playwright');
  const browser = await chromium.launch({ ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}), args: ['--no-sandbox'] });
  try {
    for (const width of [1280, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: 'light' });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${BASE}/stories/${docSlug}/`);
      const small = await page.$$eval('.story-document a', (links) => links.filter((a) => a.getBoundingClientRect().height < 44).length);
      check(`${width}: Open and Download are 44px`, small === 0 && (await page.locator('.story-document a').count()) === 2);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `document-story-${width}.png`) });
      await context.addCookies([{ name: '__Host-imc_session', value: people.admin.token, url: BASE.replace('http:', 'https:'), secure: true }]).catch(() => {});
      await page.setExtraHTTPHeaders({ Cookie: people.admin.cookie });
      await page.goto(`${BASE}/admin/drafts/${docId}`);
      await page.waitForTimeout(800);
      const tab = page.locator('#studio-tab-settings');
      if (await tab.isVisible()) await tab.click();
      const group = page.locator('[data-document-group]');
      await group.evaluate((el) => { el.open = true; el.scrollIntoView({ block: 'start' }); });
      check(`${width}: the editor shows the document fields`, await group.isVisible() && errors.length === 0, errors.join());
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `document-editor-${width}.png`) });
      // With JavaScript the editor saves first, then sends the same plain form.
      const was = draftRow(docId).document;
      await page.locator('#f-document').setInputFiles({ name: 'made-up.pdf', mimeType: 'application/pdf', buffer: pdf({ words: `Chosen at ${width}` }) });
      await Promise.all([page.waitForURL(/n=document_added/, { timeout: 15000 }), page.getByRole('button', { name: 'Upload document' }).click()]).catch(() => {});
      check(`${width}: a PDF is replaced from the editor`, draftRow(docId).document !== was && page.url().includes('n=document_added'), page.url());
      // The new editor's panel moves the same group; it is under its Details tab.
      const toNew = page.getByRole('button', { name: 'Try the new editor' });
      if (await toNew.count()) {
        await toNew.first().click();
        await page.waitForTimeout(1500);
        const bar = page.getByRole('tab', { name: 'Details' }).or(page.getByRole('button', { name: 'Details', exact: true }));
        await bar.first().click().catch(() => {});
        await page.waitForTimeout(500);
        check(`${width}: the new editor’s panel has the document field`, await page.locator('#f-document').isVisible() && errors.length === 0, errors.join());
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `document-new-editor-${width}.png`) });
      } else check(`${width}: the new editor is offered`, false);
      await page.goto(`${BASE}/admin/podcast`);
      check(`${width}: the podcast screen does not scroll sideways`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `podcast-settings-${width}.png`), fullPage: true });
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

// ---------- an earlier release ----------
async function releases() {
  if (!MAIN_DIR) return console.log('SKIP  the previous release (set MAIN_DIR)');
  await stop();
  fs.rmSync(scratch, { recursive: true, force: true }); fs.mkdirSync(scratch, { recursive: true });
  await start(MAIN_DIR);
  person('old', 'admin'); people.admin = people.old;
  const oid = await newDraft('story', 'A made-up older story', { storyBlocks: JSON.stringify([text()]) });
  check('the previous release made a database', published(await publish(oid)));
  const oldSlug = draftRow(oid).slug;
  await stop();
  await start();
  check('after the upgrade the old story is as it was', storyRow(oldSlug).document === null && storyRow(oldSlug).episode === null && (await get(`/stories/${oldSlug}/`)).status === 200);
  await setFeatures({ documents: true, podcasts: true });
  const doc = await newDraft('document', 'A made-up newer document', { storyBlocks: JSON.stringify([text()]) });
  const bare = await newDraft('document', 'A made-up document with no words', { body: '' });
  await upload(bare, pdf({ words: 'No words' }));
  await publish(bare);
  const bareSlug = draftRow(bare).slug;
  await upload(doc, pdf());
  check('publish on the new release', published(await publish(doc)));
  const ep = await newDraft('audio', 'A made-up newer episode', { storyBlocks: JSON.stringify([text()]) });
  await addRecording(ep, 100);
  await save(ep, { episodePresent: '1', episodeNumber: '3', storyBlocks: draftRow(ep).story_blocks });
  await publish(ep);
  const slug = draftRow(doc).slug, epSlug = draftRow(ep).slug;
  const kept = () => [storyRow(slug).content_type, storyRow(slug).document, storyRow(epSlug).episode].join('|');
  const was = kept();
  const bareRow = storyRow(bareSlug).document;
  await stop();
  await start(MAIN_DIR);
  const page = await get(`/stories/${slug}/`);
  check('the previous release shows the document as a readable story', page.status === 200 && page.text.includes('A made-up newer document') && page.text.includes('</html>'), page.status);
  check('and lists it', (await get('/admin/published', people.old)).text.includes('A made-up newer document') && (await feed()).stories.some((s) => s.id === slug));
  for (const s of [slug, epSlug]) {
    const re = await post('/api/admin/stories/edit', { slug: s }, people.old);
    const id = Number(/drafts\/(\d+)/.exec(re.location)?.[1]);
    const r = await post(`/api/admin/drafts/${id}/publish`, { version: draftRow(id).updated_at }, people.old);
    check('it can edit and publish it there', published(r), r.location);
  }
  check('and keeps the type, the PDF and the numbers', kept() === was, `${was} / ${kept()}`);
  const bareEdit = Number(/drafts\/(\d+)/.exec((await post('/api/admin/stories/edit', { slug: bareSlug }, people.old)).location)?.[1]);
  const bareSent = await post(`/api/admin/drafts/${bareEdit}/publish`, { version: draftRow(bareEdit).updated_at }, people.old);
  check('one with no words is readable there, and publishing it there asks for words without losing anything', (await get(`/stories/${bareSlug}/`)).status === 200 && bareSent.location.includes('e=body_required') && storyRow(bareSlug).document === bareRow, bareSent.location);
  await stop();
  await start();
  check('back on the new release the PDF is still read', (await get(`/media/stories/${slug}/${readDocument(storyRow(slug).document).file}`)).status === 200);
}

try {
  units();
  await start();
  person('admin', 'admin');
  const doc = await documents();
  await podcast();
  await screenshots(doc.slug);
  await releases();
} catch (err) {
  check('the suite ran to the end', false, err.stack);
  console.log(logs.join('').slice(-3000));
} finally {
  await stop();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
