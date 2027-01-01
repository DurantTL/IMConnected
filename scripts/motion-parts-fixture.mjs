// Shared helpers for scripts/test-motion-parts.mjs (issue #283): servers on throwaway DATA_DIRs and a small synthetic site.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { withoutEntranceScript } from './without-entrance-script.mjs';
import { findPlaywright } from './test-browser.mjs';

export const ROOT = process.cwd();
export const PORT = Number(process.env.PORT || 29300);
export const BASE = `http://localhost:${PORT}`, OLD = `http://localhost:${PORT + 1}`;
export const BASE_ROOT = process.env.BASE_ROOT || '(BASE_ROOT is not set)';
export const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-motion-'));
export const DATA = path.join(scratch, 'data');
export const delay = (ms) => new Promise((r) => setTimeout(r, ms));
export const sha = (s) => createHash('sha256').update(s).digest('hex');
export const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let checks = 0;
export const failed = [], logs = [], sessions = {};
export function check(name, ok, info = '') {
  if (ok) { checks++; console.log('PASS ' + name); return; }
  console.log(`FAIL ${name}${info ? `\n     ${info}` : ''}`);
  if (process.env.KEEP_GOING) { failed.push(name); return; }
  assert.fail(name);
}
export const total = () => checks;
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
export const want = (group) => !ONLY.length || ONLY.includes(group);

export let db;
export function openData(dir = DATA) { db = openDatabase(dir); runMigrations(db, readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'))); return db; }
export function closeData() { if (db?.isOpen) db.close(); }

const servers = [];
export function start(root, port, dataDir, label) {
  const server = spawn(process.execPath, ['dist/server/entry.mjs'], { cwd: root, env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir, SITE_URL: `http://localhost:${port}`, AUTH_SECRET: 'synthetic-motion-auth-' + 's'.repeat(40), AGENT_API_TOKEN: '', PUBLISH_TOKEN: '', RESEND_API_KEY: '', GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', DISCORD_WEBHOOK_URL: '', PHOTO_TWINS_DELAY_MS: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => logs.push(`[${label}] ${d}`)); server.stderr.on('data', (d) => logs.push(`[${label}] ${d}`));
  servers.push(server);
  server.ready = (async () => {
    let up = false;
    for (let i = 0; i < 100 && !up; i++) { try { await fetch(`http://localhost:${port}/admin/login`); up = true; } catch { await delay(100); } }
    for (let i = 0; up && i < 100; i++) { if ((await (await fetch(`http://localhost:${port}/api/search?q=sample`)).json().catch(() => ({}))).ok) break; await delay(100); }
    return up;
  })();
  return server;
}
export const stop = async (s) => { if (s.exitCode !== null || s.signalCode !== null) return; const gone = new Promise((r) => s.once('exit', r)); s.kill(); await gone; };
export const stopAll = async () => { for (const s of servers) await stop(s); };

export function chromium() {
  const playwright = findPlaywright('every group but rules');
  if (!playwright) return null;
  const { chromium: c } = playwright;
  return c.launch({ ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}), args: process.env.CHROMIUM_NO_SANDBOX ? ['--no-sandbox'] : [] });
}

export async function get(url, who, base = BASE) {
  const res = await fetch(base + url, { headers: who ? { cookie: `__Host-imc_session=${sessions[who].token}` } : {}, redirect: 'manual' });
  return { status: res.status, text: await res.text(), headers: res.headers };
}
export async function post(url, fields, who, base = BASE) {
  const res = await fetch(base + url, { method: 'POST', redirect: 'manual', headers: { cookie: `__Host-imc_session=${sessions[who]?.token}`, origin: base, 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html' }, body: new URLSearchParams(fields) });
  return { status: res.status, text: await res.text(), headers: res.headers };
}
export const signIn = async (context, who, base = BASE) => context.addCookies([{ name: '__Host-imc_session', value: sessions[who].token, url: base.replace('http://', 'https://'), secure: true, httpOnly: true }]);
/** Markup with build hashes and the generation time taken out, so two builds can be compared. */
export const normalize = (s) => withoutEntranceScript(s).replace(/\/_astro\/[^"'?]+?\.css/g, '/_astro/style.css').replace(/\/_astro\/([^"'?]+?)\.[\w-]{8}\.js/g, '/_astro/$1.js').replaceAll(OLD, BASE).replace(/"generated": "[^"]+"/, '"generated": ""');

/** A made-up picture drawn in the browser: a sky, hills and a simple building. */
export async function picture(page, seed, portrait) {
  const url = await page.evaluate(({ seed, portrait }) => {
    const c = document.createElement('canvas'); c.width = portrait ? 900 : 1600; c.height = portrait ? 1200 : 1000; const x = c.getContext('2d');
    const sky = [['#a9c7dd', '#dce7ea'], ['#c9d3d9', '#eee8da'], ['#9fbfd6', '#e9dccb'], ['#e2b592', '#f3dcb8']][seed % 4], w = c.width, h = c.height;
    x.fillStyle = sky[0]; x.fillRect(0, 0, w, h); x.fillStyle = sky[1]; x.fillRect(0, h * .38, w, h * .24);
    for (let i = 0; i < 3; i++) { x.fillStyle = ['#8a9b6e', '#70825a', '#5a6b4a'][i]; x.beginPath(); x.ellipse((seed * 263 + i * 611) % w, h * .76 + i * h * .11, w * .56, h * .25, 0, 0, 7); x.fill(); }
    const bx = w * .2 + (seed * 173) % (w * .4); x.fillStyle = '#e8e2d6'; x.fillRect(bx, h * .47, w * .24, h * .25); x.fillStyle = seed % 2 ? '#8c4f3c' : '#4a5563'; x.beginPath(); x.moveTo(bx - 30, h * .48); x.lineTo(bx + w * .12, h * .33); x.lineTo(bx + w * .24 + 30, h * .48); x.fill();
    x.fillStyle = '#3d4a57'; for (let i = 0; i < 4; i++) x.fillRect(bx + w * .025 + i * w * .055, h * .54, w * .028, h * .09);
    for (let i = 0; i < 6; i++) { const px = bx - w * .1 + i * w * .07; x.fillStyle = ['#b3563f', '#31567a', '#d9b45a', '#4f6f52'][(i + seed) % 4]; x.fillRect(px, h * .76, w * .028, h * .11); x.fillStyle = '#c99a7c'; x.beginPath(); x.arc(px + w * .014, h * .735, w * .017, 0, 7); x.fill(); }
    return c.toDataURL('image/jpeg', .85);
  }, { seed, portrait });
  return Buffer.from(url.split(',')[1], 'base64');
}

const DAY = 86400000;
export const day = (n) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);
/** An administrator, an editor and a contributor, one issue with a cover, and a dozen made-up stories with photos. */
export async function seed(page, dir = DATA) {
  openData(dir);
  const now = Date.now(), run = (sql, ...v) => db.prepare(sql).run(...v);
  run('INSERT INTO app_state(key,value,updated_at) VALUES(?,?,?)', 'git_adopted_at', String(now), now);
  for (const [key, role, access] of [['admin', 'admin', 'full'], ['editor', 'editor', 'full'], ['contributor', 'editor', 'contributor']]) {
    const id = Number(run("INSERT INTO users(email,name,role,access,status,created_at,updated_at) VALUES(?,?,?,?,'active',?,?)", `${key}@synthetic.invalid`, `Synthetic ${key}`, role, access, now, now).lastInsertRowid);
    const token = randomBytes(32).toString('base64url');
    run('INSERT INTO sessions(id,user_id,created_at,last_seen_at,expires_at,mfa_passed) VALUES(?,?,?,?,?,1)', sha(token), id, now, now, now + 3 * 3600000);
    sessions[key] = { id, token };
  }
  run("INSERT INTO newsletter_issues(number,date,title,headline,editor_note,created_at,updated_at) VALUES(1,?,'A sample issue','Sample headline for the issue','A made-up note from the editor.',?,?)", day(3), now, now);
  const list = [
    ['sample-panel', 'A sample featured story about a community garden', 'features', '', 1, 1],
    ['sample-story', 'Sample church members paint the fellowship hall together', 'news', 'churches', 2, 0],
    ['sample-supper', 'Sample neighbors share an evening meal', 'news', 'churches', 3, 0],
    ['sample-kids', 'Sample children plant a row of bulbs', 'kids', '', 4, 0],
    ['sample-youth', 'Sample youth group serves breakfast', 'youth', 'youth', 5, 0],
    ['sample-schools', 'Sample school holds a reading week', 'news', 'schools', 6, 0],
    ['sample-camp', 'Sample camp opens its trails', 'news', 'camp', 7, 0],
    ...Array.from({ length: 8 }, (_, i) => [`sample-news-${i}`, `Sample news item number ${i + 1}`, 'news', 'churches', 8 + i, 0]),
  ];
  let n = 0;
  for (const [slug, title, section, area, age, featured] of list) {
    n++;
    const bytes = await picture(page, n), rel = `stories/${slug}/${sha(bytes)}.jpg`;
    fs.mkdirSync(path.dirname(path.join(dir, 'media', rel)), { recursive: true }); fs.writeFileSync(path.join(dir, 'media', rel), bytes);
    const body = 'A made-up opening paragraph with a [sample link](https://example.org/) in it, long enough to look like the start of a story.\n\n' + 'Another made-up paragraph about an ordinary day that never happened, written only to fill the page. '.repeat(5);
    const id = Number(run(`INSERT INTO stories(slug,title,dek,section,area,author,church,date,body,image,image_alt,featured,draft,status,source,published_at,updated_at,newsletter_issue)
      VALUES(?,?,?,?,?,'Synthetic Author','Synthetic Church',?,?,?,?,?,0,'live','editor',?,?,?)`, slug, title, 'A made-up summary of this sample story, long enough to wrap onto a second line.', section, area, day(age),
    Array.from({ length: 4 }, () => body).join('\n\n'), `/media/${rel}`, 'A made-up photograph.', featured, now - age * DAY, now, age < 8 ? 1 : null).lastInsertRowid);
    run('INSERT INTO story_photos(story_id,position,kind,path,alt,sha256,bytes) VALUES(?,?,?,?,?,?,?)', id, 0, 'lead', rel, 'A made-up photograph.', sha(bytes), bytes.length);
  }
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
}
