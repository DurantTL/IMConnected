// The time limit on requests to other services (src/lib/db/deadline.mjs): it must hold while the body is still
// arriving, even when Node collects garbage meanwhile. Turnstile and every Google Drive call are tried against the
// same kind of answer. No build and no outside service needed (a local server and a made-up key).
// Usage: node scripts/test-deadline.mjs
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { answerText, withDeadline } from '../src/lib/db/deadline.mjs';
import { createDriveClient, driveConfig } from '../src/lib/db/gdrive.mjs';
import { verifyTurnstile } from '../src/lib/turnstile.ts';

if (typeof globalThis.gc !== 'function') process.exit(spawnSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url)], { stdio: 'inherit' }).status ?? 1);

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { if (ok) passed++; else failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`); };
const stray = [];
process.on('unhandledRejection', (e) => stray.push(String(e)));

const server = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    if (req.url === '/silent') return; // never even answers
    res.writeHead(200);
    if (req.url === '/fast') return res.end('ok');
    const drip = setInterval(() => res.write(' '), 200);
    const end = setTimeout(() => res.end('late'), 5000);
    res.on('close', () => { clearInterval(drip); clearTimeout(end); });
  });
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
const collecting = setInterval(() => globalThis.gc(), 100);

const ask = (path) => withDeadline(1500, async (signal) => {
  const res = await fetch(base + path, { method: 'POST', body: new URLSearchParams({ a: 'b' }), signal });
  return res.text();
});
const timed = async (path) => { const t = Date.now(); try { return { value: await ask(path), ms: Date.now() - t }; } catch (e) { return { error: e.name, ms: Date.now() - t }; } };
const ten = (path) => Promise.all(Array.from({ length: 10 }, () => timed(path)));

const slow = await ten('/slow');
check('an answer that keeps dripping is given up on time, garbage collection or not', slow.every((r) => r.error === 'TimeoutError' && r.ms >= 1400 && r.ms < 4000), JSON.stringify(slow));
const silent = await ten('/silent');
check('a service that never answers is given up on time', silent.every((r) => r.error === 'TimeoutError' && r.ms >= 1400 && r.ms < 4000), JSON.stringify(silent));
const fast = await ten('/fast');
check('a normal answer comes through at once', fast.every((r) => r.value === 'ok' && r.ms < 1400), JSON.stringify(fast));
const own = await withDeadline(1000, async () => { throw new Error('mine'); }).catch((e) => e.message);
check('another error keeps its own message', own === 'mine', own);
check('no rejection is left unhandled', stray.length === 0, stray.join(' | '));
// No request to another service may go back to relying on the signal alone.
for (const file of ['src/lib/mail/http.ts', 'src/lib/turnstile.ts', 'src/lib/auth/oauth.ts', 'src/lib/db/gdrive.mjs', 'src/pages/api/submit.ts']) {
  const source = fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  check(`${file} uses withDeadline() and no signal of its own`, /withDeadline\(/.test(source) && !/AbortSignal\.timeout\(|new AbortController\(/.test(source));
}

for (const file of ['src/lib/email.ts', 'src/lib/mail/send.ts', 'src/lib/mail/resend.ts', 'src/lib/mail/ses.ts']) {
  check(`${file} makes no request of its own`, !/\bfetch\(/.test(fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')));
}

// ---- answers that send their headers and then stall or drip ----
// `open` counts answers still being sent: a caller that has given up must also have closed the connection.
let open = 0;
let drive = {}; // step -> 'ok' | 'stall' | 'drip', or a status
const other = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const step = req.url.startsWith('/token') ? 'token' : req.url.startsWith('/upload/') ? 'start' : req.url.startsWith('/put') ? 'put' : req.method === 'DELETE' ? 'delete' : req.url.startsWith('/drive/') ? 'list' : 'other';
    const [status, how = 'ok'] = String(drive[step] ?? '200').split(':');
    const body = step === 'token' ? '{"access_token":"made-up","expires_in":3600}' : step === 'list' ? '{"files":[]}' : step === 'put' ? '{"id":"made-up-file"}' : '{"success":true}';
    res.writeHead(Number(status), step === 'start' ? { Location: `${otherBase}/put` } : {});
    if (how === 'ok') return res.end(body);
    open++;
    res.write(body.slice(0, 5));
    const drip = how === 'drip' ? setInterval(() => res.write(' '), 100) : null;
    const end = setTimeout(() => res.end(body.slice(5)), 8000);
    res.on('close', () => { open--; clearInterval(drip); clearTimeout(end); });
  });
}).listen(0, '127.0.0.1');
await new Promise((r) => other.once('listening', r));
const otherBase = `http://127.0.0.1:${other.address().port}`;
const closed = async () => { for (let i = 0; i < 20 && open > 0; i++) await new Promise((r) => setTimeout(r, 50)); return open === 0; };
const took = async (work) => { const t = Date.now(); try { return { value: await work(), ms: Date.now() - t }; } catch (e) { return { error: String(e.message), status: e.status, ms: Date.now() - t }; } };
const show = (r) => `${JSON.stringify(r)} still open: ${open}`;

drive = { other: '200:drip' };
let r = await took(() => withDeadline(1000, async (signal) => answerText(await fetch(`${otherBase}/x`, { method: 'POST', body: 'a', signal }), signal)));
check('answerText(): the caller is let go on time and the connection is closed', /too long/.test(r.error ?? '') && r.ms < 3000 && await closed(), show(r));
drive = {};
r = await took(() => withDeadline(1000, async (signal) => answerText(await fetch(`${otherBase}/x`, { signal }), signal, 3)));
check('answerText(): a body over the limit is null', r.value === null, show(r));
{
  // Node often closes the connection by itself on an abort, so the cancel is checked on a body that only it can stop.
  let cancelled = 0;
  const stalled = new Response(new ReadableStream({ pull: () => new Promise(() => {}), cancel: () => { cancelled++; } }));
  const s = await took(() => withDeadline(200, (signal) => answerText(stalled, signal)));
  await new Promise((resolve) => setTimeout(resolve, 20));
  check('answerText(): time up cancels the body itself', /too long/.test(s.error ?? '') && cancelled === 1, `${cancelled} ${show(s)}`);
}

for (const how of ['stall', 'drip']) {
  drive = { other: `200:${how}` };
  r = await took(() => verifyTurnstile('token', '', { TURNSTILE_SECRET_KEY: 'made-up', TURNSTILE_VERIFY_URL: `${otherBase}/verify` }));
  check(`Turnstile (${how}): unreachable after 5 s`, r.value === 'unreachable' && r.ms >= 4500 && r.ms < 7000 && await closed(), show(r));
}

const key = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
const cfg = driveConfig({ GDRIVE_SERVICE_ACCOUNT_JSON: Buffer.from(JSON.stringify({ client_email: 'backup@example.test', private_key: key })).toString('base64'), GDRIVE_FOLDER_ID: 'synthetic-folder-id', GDRIVE_API_URL: otherBase, GOOGLE_OAUTH_TOKEN_URL: `${otherBase}/token` });
const client = () => createDriveClient(cfg, { limits: { token: 1000, api: 1000, start: 1000, upload: 1000 } });
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'imc-deadline-')), 'a.db');
fs.writeFileSync(file, 'synthetic');
const upload = () => client().uploadFile(file, 'imconnected-2000-01-01.db', 'application/octet-stream');
const bounded = (x) => x.ms < 4000;
for (const how of ['stall', 'drip']) {
  drive = { token: `200:${how}` };
  r = await took(() => client().accessToken());
  check(`Drive sign-in (${how}) gives up`, /no access token/.test(r.error ?? '') && bounded(r) && await closed(), show(r));
  drive = { token: `400:${how}` };
  r = await took(() => client().accessToken());
  check(`Drive sign-in (${how}, refused): the status is still reported`, r.status === 400 && bounded(r) && await closed(), show(r));
  drive = { list: `200:${how}` };
  r = await took(() => client().listFolder());
  check(`Drive listing (${how}) gives up`, /unexpected answer/.test(r.error ?? '') && bounded(r) && await closed(), show(r));
  drive = { delete: `404:${how}` };
  r = await took(() => client().deleteFile('made-up-file'));
  check(`Drive delete (${how}): the status decides, without waiting for the body`, !r.error && bounded(r) && await closed(), show(r));
  drive = { start: `200:${how}` };
  r = await took(upload);
  check(`Drive upload start (${how}) does not wait for the body`, r.value?.id === 'made-up-file' && bounded(r) && await closed(), show(r));
  drive = { put: `200:${how}` };
  r = await took(upload);
  check(`Drive upload answer (${how}) gives up`, /timed out/.test(r.error ?? '') && bounded(r) && await closed(), show(r));
}
drive = {};
r = await took(upload);
check('a normal Drive upload still works', r.value?.id === 'made-up-file', show(r));
fs.rmSync(path.dirname(file), { recursive: true, force: true });
other.closeAllConnections();
other.close();

clearInterval(collecting);
server.closeAllConnections();
server.close();
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
