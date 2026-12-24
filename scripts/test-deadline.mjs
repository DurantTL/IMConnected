// The time limit on requests to other services (src/lib/db/deadline.mjs): it must hold while the body is still
// arriving, even when Node collects garbage meanwhile. No build and no outside service needed.
// Usage: node scripts/test-deadline.mjs
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withDeadline } from '../src/lib/db/deadline.mjs';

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
check('email sending uses it', !/AbortSignal\.timeout\(/.test(fs.readFileSync(new URL('../src/lib/email.ts', import.meta.url), 'utf8')));

clearInterval(collecting);
server.closeAllConnections();
server.close();
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
