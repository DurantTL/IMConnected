#!/usr/bin/env node
// Runs end-to-end suites side by side, each with its own ports and throwaway folders (issue #336).
//   npm run build
//   node scripts/run-tests.mjs core                      # what every pull request runs
//   node scripts/run-tests.mjs browser                   # core with Playwright, and the suites that are all browser
//   node scripts/run-tests.mjs test-magazine test-social # any suites by name
// JOBS (default: half the processors, at least 2) is how many run at once; TIMEOUT_MINUTES (default 15) is the
// limit for one suite; LOG_DIR keeps each suite's whole output. A suite that fails is named with its failed checks.
// A few suites outside the groups use a fixed address, so don't run those twice at once on one computer.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Suites that expect a server which is already running.
const NEEDS_SERVER = new Set(['test-editor-auth', 'test-editor-drafts', 'test-editor-passkeys']);

// These rebuild dist/ while they run, which takes the server away from any suite beside them, so they run first and alone.
const ALONE = new Set(['test-scheduled-publish', 'test-story-store']);

// Permissions is a group of its own so it can have its own CI job: it is the slowest.
const GROUPS = {
  permissions: ['test-permissions'],
  core: [
    'test-editor-auth', 'test-editor-oauth', 'test-editor-submissions', 'test-public-pages', 'test-photo-privacy',
    'test-backups', 'test-scheduled-publish', 'test-magazine', 'test-website-screen', 'test-newsletters', 'test-social', 'test-family-notices',
  ],
};
GROUPS.browser = [...GROUPS.core, 'test-editor-accounts', 'test-editor-passkeys'];

const names = [...new Set(process.argv.slice(2).flatMap((a) => GROUPS[a] ?? [path.basename(a, '.mjs')]))];
names.sort((a, b) => ALONE.has(b) - ALONE.has(a));
if (!names.length) {
  console.error(`Name suites or a group (${Object.keys(GROUPS).join(', ')}).`);
  process.exit(2);
}
const missing = names.filter((n) => !fs.existsSync(path.join(ROOT, 'scripts', `${n}.mjs`)));
if (missing.length || !fs.existsSync(path.join(ROOT, 'dist/server/entry.mjs'))) {
  console.error(missing.length ? `No such suite: ${missing.join(', ')}` : 'Run `npm run build` first.');
  process.exit(2);
}

const jobs = Math.max(1, Number(process.env.JOBS) || Math.max(2, Math.floor(os.availableParallelism() / 2)));
const limit = (Number(process.env.TIMEOUT_MINUTES) || 15) * 60_000;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-run-'));
const logDir = path.resolve(process.env.LOG_DIR || path.join(work, 'logs'));
fs.mkdirSync(logDir, { recursive: true });

const running = new Set();
const killGroup = (child) => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } };
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { running.forEach(killGroup); fs.rmSync(work, { recursive: true, force: true }); process.exit(130); });

// A process group of its own, so that the servers a suite started end with it.
function start(args, env, out) {
  const child = spawn(process.execPath, args, { cwd: ROOT, env, detached: true, stdio: ['ignore', out, out] });
  running.add(child);
  child.done = new Promise((resolve) => child.on('exit', (code, signal) => resolve(code ?? signal)));
  return child;
}

const listening = (port) => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1', () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
});

async function run(name, index) {
  // Each suite has a hundred ports to itself: PORT, the ones after it, and its mock services.
  // PORT_BASE moves a second run on the same computer out of the way.
  const port = (Number(process.env.PORT_BASE) || 20000) + index * 100;
  const dir = path.join(work, name);
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  const env = {
    ...process.env,
    NO_PROXY: 'localhost,127.0.0.1', no_proxy: 'localhost,127.0.0.1',
    PORT: String(port), MOCK_EMAIL_PORT: String(port + 51), MOCK_GDRIVE_PORT: String(port + 52), MOCK_OIDC_PORT: String(port + 53),
    SCRATCH: path.join(dir, 'scratch'), DATA_DIR: path.join(dir, 'data'),
  };
  // A suite that starts its own server sets its address itself.
  if (NEEDS_SERVER.has(name)) env.SITE_URL = `http://localhost:${port}`;
  // A suite decides these for itself; a value from the shell must not reach a real service.
  for (const key of ['RESEND_API_KEY', 'EMAIL_API_URL', 'GDRIVE_SERVICE_ACCOUNT_JSON', 'GDRIVE_FOLDER_ID', 'DISCORD_WEBHOOK_URL', 'TURNSTILE_SECRET_KEY', 'AGENT_API_TOKEN', 'PUBLISH_TOKEN']) delete env[key];

  const log = path.join(logDir, `${name}.log`);
  const out = fs.openSync(log, 'w');
  const began = Date.now();
  let server;
  let code;
  let timedOut = false;
  try {
    if (NEEDS_SERVER.has(name)) {
      server = start(['dist/server/entry.mjs'], { ...env, HOST: '127.0.0.1', AUTH_SECRET: `synthetic-${name}-`.padEnd(40, 's'), TRUST_PROXY: 'true' }, out);
      for (let i = 0; i < 300 && !(await listening(port)); i++) await new Promise((r) => setTimeout(r, 100));
    }
    const suite = start([path.join('scripts', `${name}.mjs`)], env, out);
    const timer = setTimeout(() => { timedOut = true; killGroup(suite); }, limit);
    code = await suite.done;
    clearTimeout(timer);
    killGroup(suite);
    running.delete(suite);
  } finally {
    if (server) { killGroup(server); running.delete(server); }
    fs.closeSync(out);
  }

  const seconds = Math.round((Date.now() - began) / 1000);
  const text = fs.readFileSync(log, 'utf8');
  const lines = text.split('\n');
  const skipped = lines.filter((l) => /^SKIP\b/.test(l)).length;
  const ok = code === 0 && !timedOut;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  (${seconds}s${skipped ? `, ${skipped} skipped` : ''}${timedOut ? ', over the time limit' : ''})`);
  if (!ok) {
    const failed = lines.filter((l) => /^\s*FAIL\b/.test(l));
    // A suite that crashed has no FAIL line, so the end of its output says why.
    const detail = failed.length ? failed.slice(0, 40) : lines.slice(-30);
    console.log(detail.map((l) => `      ${l.slice(0, 300)}`).join('\n'));
    if (process.env.GITHUB_ACTIONS) {
      const first = (failed[0] ?? detail.filter(Boolean).at(-1) ?? 'no output').slice(0, 300).replace(/%/g, '%25').replace(/\r/g, '%0D');
      console.log(`::error title=${name} failed::${first}`);
    }
  }
  return { name, ok, seconds, skipped };
}

const results = [];
let next = 0;
while (next < names.length && ALONE.has(names[next])) {
  results[next] = await run(names[next], next);
  next++;
}
await Promise.all(Array.from({ length: Math.min(jobs, names.length - next) }, async () => {
  while (next < names.length) {
    const index = next++;
    results[index] = await run(names[index], index);
  }
}));

const failed = results.filter((r) => !r.ok);
if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = results.map((r) => `| ${r.name} | ${r.ok ? 'passed' : '**failed**'} | ${r.seconds}s | ${r.skipped} |`);
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['| Suite | Result | Time | Skipped |', '| --- | --- | --- | --- |', ...rows, ''].join('\n'));
}
console.log(failed.length ? `\n${failed.length} of ${results.length} suites failed: ${failed.map((r) => r.name).join(', ')}` : `\nAll ${results.length} suites passed.`);
if (process.env.LOG_DIR) console.log(`Logs are in ${logDir}`);
fs.rmSync(work, { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
