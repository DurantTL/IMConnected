#!/usr/bin/env node
// The email services (issue #248): AWS's SigV4 test vectors, migration 061 on a database from the previous release, the
// sending rules (result classes, backup, no second send, the 8 seconds, the hourly limit, senders, what is stored) in
// process against local mocks of Resend and Amazon SES, the unchanged default requests to Resend, and
// /admin/services/email against the BUILT server. Throwaway DATA_DIR, made-up keys, example.org addresses only; nothing
// real is contacted.
//   npm run build
//   node scripts/test-email-services.mjs      # from the repo root; PORT (default 5801), MAIL_PORT = PORT+1
// OLD_ROOT=<built checkout of the previous release> also starts that release on the newer database.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'vite';
import { TOTP, Secret } from 'otpauth';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';
import { capture } from './fixtures/resend-cases.mjs';

process.env.PHOTO_TWINS_DELAY_MS ||= '3600000';
const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 5801);
const MAIL_PORT = PORT + 1;
const CAPTURE_PORT = PORT + 2;
const BASE = `http://localhost:${PORT}`;
const MOCK = `http://127.0.0.1:${MAIL_PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-mail-'));
const AUTH_SECRET = 'synthetic-mail-auth-' + 'm'.repeat(40);
const SECRET_32 = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const RESEND_KEY = 're_madeUpKeyMail_7Qw3Zk9Lm2Xv8Rt';
const SES_ID = 'AKIAMADEUPKEY0000000';
const SES_SECRET = 'madeUpSesSecret+Kp9/Lm2Xv8RtQw3Zk9Hs6';
const KEY_VARS = ['RESEND_API_KEY', 'EMAIL_FROM', 'EMAIL_REPLY_TO', 'EMAIL_API_URL', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY', 'SES_REGION', 'SES_CONFIGURATION_SET', 'SES_API_URL', 'SES_TEST_ENDPOINTS'];
for (const k of KEY_VARS) delete process.env[k];

let passes = 0, fails = 0, server, mock, db, vite;
const logs = [];
const check = (name, ok, extra = '') => { if (ok) { passes++; if (process.env.VERBOSE) console.log('PASS  ' + name); } else { fails++; console.log(`FAIL  ${name}  ${extra}`); } };
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(100); } return false; }
const q = (sql, ...a) => db.prepare(sql).all(...a);
const one = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const ALL_MIGRATIONS = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));
const PREVIOUS = ALL_MIGRATIONS.filter((m) => !m.name.startsWith('061_'));

// ================= the mock services =================
// How each one behaves now; `got` records every request.
const mode = { resend: 'ok', ses: 'ok' };
const got = [];
let delay = 0;

/** Is the SES request signed with the made-up secret, over what actually arrived? Worked out here, not with the site's code. */
function signedWell(req, body) {
  const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([a-z0-9-]+)\/ses\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(req.headers.authorization ?? '');
  if (!m || m[1] !== SES_ID) return false;
  const [, , day, region, signed, signature] = m;
  const hash = (v) => createHash('sha256').update(v).digest('hex');
  const mac = (k, v) => createHmac('sha256', k).update(v).digest();
  const canonical = ['POST', req.url, '', ...signed.split(';').map((h) => `${h}:${req.headers[h]}`), '', signed, hash(body)].join('\n');
  const scope = `${day}/${region}/ses/aws4_request`;
  const key = mac(mac(mac(mac(`AWS4${SES_SECRET}`, day), region), 'ses'), 'aws4_request');
  const want = mac(key, ['AWS4-HMAC-SHA256', req.headers['x-amz-date'], scope, hash(canonical)].join('\n')).toString('hex');
  return signed === 'content-type;host;x-amz-date' && want === signature;
}

function startMock() {
  mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const service = req.url.startsWith('/v2/') ? 'ses' : 'resend';
      let json = null;
      try { json = JSON.parse(body); } catch { /* recorded as it came */ }
      got.push({ service, path: req.url, headers: req.headers, body, json, signed: service === 'ses' ? signedWell(req, body) : undefined, at: Date.now() });
      let how = mode[service];
      if (how.startsWith('once:')) { mode[service] = 'ok'; how = how.slice(5); }
      if (delay && service === 'resend') await sleep(delay);
      const answer = (status, data, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(JSON.stringify(data)); };
      if (how === 'ok') return answer(200, service === 'ses' ? { MessageId: 'mock' } : { id: 'mock' });
      if (how === 'refuse') return answer(403, { message: `Email address is not verified: victim-person@example.org (key ${service === 'ses' ? SES_ID : RESEND_KEY})` });
      if (how === 'throttle') return answer(400, { Message: 'Rate exceeded' }, { 'x-amzn-ErrorType': 'ThrottlingException:http://internal.amazon.com/' });
      if (how === 'capital') return answer(403, { Message: 'User is not authorized to perform ses:SendEmail' });
      if (how === 'limit') return answer(429, { message: 'Too many requests' }, { 'retry-after': '1' });
      if (how === 'fail') return answer(500, { message: 'mock failure' });
      if (how === 'conflict') return answer(409, { message: 'mock conflict' });
      if (how === 'timeout408') return answer(408, { message: 'mock' });
      if (how === 'redirect') return answer(307, {}, { Location: `${MOCK}/redirected` });
      if (how === 'reset') return req.socket.destroy();
      if (how === 'garbage') return req.socket.end('not an HTTP answer\r\n\r\n');
      if (how === 'hang') return;
      if (how === 'slow-ok' || how === 'slow-refuse') {
        res.writeHead(how === 'slow-ok' ? 200 : 403, { 'Content-Type': 'application/json' });
        return void res.write('{"mes'); // never ends
      }
    });
  });
  return new Promise((r) => mock.listen(MAIL_PORT, '127.0.0.1', r));
}
const sent = (service) => got.filter((g) => g.service === service);

// ================= (1) AWS SigV4 test vectors =================
async function vectors() {
  const { signV4 } = await vite.ssrLoadModule('/src/lib/mail/sigv4.ts');
  const sign = (method, url, headers = {}, body = '') =>
    signV4({ method, url: new URL(url), headers, body, accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 'service', now: Date.UTC(2015, 7, 30, 12, 36, 0) });
  const base = 'https://example.amazonaws.com/';
  const signature = (h) => h.Authorization.split('Signature=')[1];
  const get = sign('GET', base);
  check('get-vanilla', get.Authorization === 'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31', get.Authorization);
  check('...with the date header', get['X-Amz-Date'] === '20150830T123600Z');
  check('get-vanilla-query-order-key-case', signature(sign('GET', `${base}?Param2=value2&Param1=value1`)) === 'b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500');
  check('post-vanilla', signature(sign('POST', base)) === '5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b');
  check('post-x-www-form-urlencoded', signature(sign('POST', base, { 'Content-Type': 'application/x-www-form-urlencoded' }, 'Param1=value1')) === 'ff11897932ad3f4e8b18135d722051e5ac45fc38421b1da7b9d196a0fe09473a');
}

// ================= (2) migration =================
function migration() {
  const dir = path.join(scratch, 'm061');
  const d = openDatabase(dir);
  runMigrations(d, PREVIOUS);
  d.prepare("INSERT INTO users (email, name, role, access, status, created_at, updated_at) VALUES ('a@example.org', 'a', 'admin', 'full', 'active', 1, 1)").run();
  d.prepare("INSERT INTO service_secrets (service, config, secrets, version, updated_at) VALUES ('resend', '{\"from\":\"a@example.org\"}', '{}', 1, 1)").run();
  const before = JSON.stringify([d.prepare('SELECT * FROM users').all(), d.prepare('SELECT * FROM service_secrets').all()]);
  const applied = runMigrations(d, ALL_MIGRATIONS);
  check('migration 061 applies on a populated database from the previous release', applied.join() === '061_email_settings.sql', applied.join());
  check('...changing no account or saved key', JSON.stringify([d.prepare('SELECT * FROM users').all(), d.prepare('SELECT * FROM service_secrets').all()]) === before);
  check('...and adds empty tables', ['email_settings', 'email_log', 'email_hour'].every((t) => d.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n === 0));
  d.close();
  const old = openDatabase(dir);
  const again = runMigrations(old, PREVIOUS);
  check('the previous release opens the newer database: nothing to apply, no error, data readable', again.length === 0 && old.prepare('SELECT COUNT(*) n FROM users').get().n === 1);
  old.close();
}

// ================= (3) sending, in process =================
const RESEND = { RESEND_API_KEY: RESEND_KEY, EMAIL_API_URL: `${MOCK}/emails` };
const SES = { SES_ACCESS_KEY_ID: SES_ID, SES_SECRET_ACCESS_KEY: SES_SECRET, SES_REGION: 'us-east-2', SES_API_URL: `${MOCK}/v2/email/outbound-emails` };
const FROM = 'Synthetic News <news@example.org>';
const ENV = { ...RESEND, ...SES, EMAIL_CONFIRM_SECRET: 'synthetic-confirm-' + 'c'.repeat(32) };

async function sending() {
  const dir = path.join(scratch, 'unit');
  const d = openDatabase(dir);
  runMigrations(d, ALL_MIGRATIONS);
  d.prepare("INSERT INTO app_state (key, value, updated_at) VALUES ('git_adopted_at', '1', 1)").run();
  d.prepare("INSERT INTO users (id, email, name, role, access, status, created_at, updated_at) VALUES (7, 'u@example.org', 'Synthetic Unit', 'admin', 'full', 'active', 1, 1)").run();
  d.close();
  process.env.DATA_DIR = dir;
  process.env.AUTH_SECRET = AUTH_SECRET;
  // email.ts first: it sits in a circle of imports with the database.
  const E = await vite.ssrLoadModule('/src/lib/email.ts');
  const S = await vite.ssrLoadModule('/src/lib/mail/settings.ts');
  const L = await vite.ssrLoadModule('/src/lib/mail/log.ts');
  const Ses = await vite.ssrLoadModule('/src/lib/mail/ses.ts');
  const Sec = await vite.ssrLoadModule('/src/lib/service-secrets.ts');
  const w = openDatabase(dir);
  w.exec('PRAGMA busy_timeout = 5000');

  const seen = [];
  const keep = (level) => { const real = console[level]; console[level] = (...a) => seen.push(a.join(' ')); return () => (console[level] = real); };
  const restore = [keep('log'), keep('warn'), keep('error')];
  const results = [];
  const version = () => w.prepare('SELECT version v FROM email_settings').get()?.v ?? 0;
  const set = (input) => S.saveSettings(input, version(), 7, '127.0.0.1');
  const reset = () => { got.length = 0; mode.resend = 'ok'; mode.ses = 'ok'; delay = 0; w.exec('DELETE FROM email_hour'); w.exec('DELETE FROM email_log'); };
  const rows = () => w.prepare('SELECT * FROM email_log ORDER BY id').all();
  const send = async (over = {}, env = { ...ENV, EMAIL_FROM: FROM }) => {
    const t = Date.now();
    const r = await E.postEmail({ to: 'reader-private@example.org', purpose: 'editorial', subject: 'Synthetic subject words', text: 'Synthetic body words', html: '<p>Synthetic body words</p>', ...over }, env);
    results.push(r);
    return { ...r, ms: Date.now() - t };
  };
  const counts = () => `${sent('resend').length},${sent('ses').length}`;

  // the defaults are what the site did before
  reset();
  const captured = await capture(E, CAPTURE_PORT);
  const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/fixtures/resend-requests.json'), 'utf8'));
  check('with nothing changed, every request to Resend is byte for byte what the previous release sent', captured.length === fixture.length && fixture.every((f, i) => JSON.stringify(f) === JSON.stringify(captured[i])), captured.map((c, i) => (JSON.stringify(c) === JSON.stringify(fixture[i]) ? '' : c.name)).filter(Boolean).join());

  // Amazon SES
  check('save SES as the service', set({ service: 'ses' }).result === 'saved');
  reset();
  let r = await send({}, { ...ENV, EMAIL_FROM: FROM, SES_CONFIGURATION_SET: 'synthetic-set' });
  let m = sent('ses')[0];
  check('SES: one signed request, accepted', r.sent && counts() === '0,1' && m.signed === true && m.path === '/v2/email/outbound-emails', `${counts()} ${m?.signed}`);
  check('...Simple content with sender, recipient, reply-to and configuration set', m.json.FromEmailAddress === FROM && m.json.Destination.ToAddresses.join() === 'reader-private@example.org' && m.json.ReplyToAddresses.length === 1 && m.json.Content.Simple.Subject.Data === 'Synthetic subject words' && m.json.Content.Simple.Body.Html.Data.includes('body words') && m.json.ConfigurationSetName === 'synthetic-set');
  check('...a sender name outside ASCII is MIME encoded, one with a dot quoted', Ses.sesAddress('Caf\u00e9 <a@example.org>') === `=?UTF-8?B?${Buffer.from('Caf\u00e9').toString('base64')}?= <a@example.org>` && Ses.sesAddress('J. Smith <a@example.org>') === '"J. Smith" <a@example.org>' && Ses.sesAddress('a@example.org') === 'a@example.org' && Ses.sesAddress('\u65e5'.repeat(60) + ' <a@example.org>').split(' ').every((x) => x.length <= 75));
  for (const bad of ['evil.invalid/x?', 'us-east-1.evil.invalid', 'us-east-1@evil.invalid', 'US-EAST-1', 'us-east-1\n', 'x']) {
    reset();
    r = await send({}, { ...SES, SES_REGION: bad, EMAIL_FROM: FROM });
    check(`region ${JSON.stringify(bad)} is not used to build an address`, !r.sent && got.length === 0, r.reason);
  }
  const real = 'https://email.eu-west-1.amazonaws.com/v2/email/outbound-emails';
  check('the address comes from the region', Ses.sesEndpoint('eu-west-1', {}).href === real);
  check('the test override is ignored in production', Ses.sesEndpoint('eu-west-1', { NODE_ENV: 'production', SES_API_URL: `${MOCK}/x` }).href === real);
  check('...unless the test flag is set', Ses.sesEndpoint('eu-west-1', { NODE_ENV: 'production', SES_TEST_ENDPOINTS: '1', SES_API_URL: `${MOCK}/x` }).href === `${MOCK}/x`);
  check('...and only https or loopback http', Ses.sesEndpoint('eu-west-1', { SES_API_URL: 'http://example.org/x' }) === null && Ses.sesEndpoint('eu-west-1', { SES_API_URL: 'nonsense' }) === null && Ses.sesEndpoint('eu-west-1', { SES_API_URL: 'https://example.org/x' }).host === 'example.org');
  reset();
  const batch = await E.postEmailBatch(['a@example.org', 'b@example.org', 'c@example.org'].map((to) => ({ to, subject: 's', text: 't', html: 'h' })), { ...ENV, EMAIL_FROM: FROM }, 'editorial');
  check('a batch through SES is one request per message', batch.sent === 3 && counts() === '0,3' && sent('ses').every((x) => x.signed));

  reset();
  r = await send({}, { ...ENV, EMAIL_FROM: '"Caf\u00e9" <a@example.org>', EMAIL_REPLY_TO: '\u00c9quipe <x@example.org>' });
  const word = (t) => `=?UTF-8?B?${Buffer.from(t).toString('base64')}?=`;
  check('...the reply-to is encoded like the sender, and quotes around a name are not part of it', r.sent && sent('ses')[0].json.FromEmailAddress === `${word('Caf\u00e9')} <a@example.org>` && sent('ses')[0].json.ReplyToAddresses[0] === `${word('\u00c9quipe')} <x@example.org>`, JSON.stringify(sent('ses')[0]?.json));
  reset(); mode.ses = 'once:throttle';
  r = await send();
  check('SES: a 400 that says throttling is retried once like a 429', r.sent && counts() === '0,2', counts());
  reset(); mode.ses = 'capital';
  r = await send();
  check('...and the reason is read from "Message" too', !r.sent && /not authorized/.test(r.detail ?? '') && counts() === '0,1', JSON.stringify(r));

  // result classes: what may be tried again
  for (const [main, service] of [['resend', 'ses'], ['ses', 'resend']]) {
    check(`main ${main}, backup ${service}`, ['saved', 'unchanged'].includes(set({ service: main, backup: service }).result));
    reset();
    r = await send();
    check(`${main} accepts: the backup is not used`, r.sent && !r.backup && sent(service).length === 0 && sent(main).length === 1);
    reset(); mode[main] = 'refuse';
    r = await send();
    check(`${main} refuses (403): the backup sends it once`, r.sent && r.backup && sent(main).length === 1 && sent(service).length === 1, counts());
    check('...recorded as the backup', rows().length === 1 && rows()[0].backup === 1 && rows()[0].service === service && rows()[0].result === 'accepted');
    reset(); mode[main] = 'once:limit';
    r = await send();
    check(`${main} says too many requests once: retried there and sent`, r.sent && sent(main).length === 2 && sent(service).length === 0 && r.ms >= 900, counts());
    reset(); mode[main] = 'limit';
    r = await send();
    check(`${main} says too many requests twice: then the backup`, r.sent && sent(main).length === 2 && sent(service).length === 1, counts());
    reset(); mode[main] = 'limit'; mode[service] = 'limit';
    r = await send();
    check('one retry in all, whatever both answer', !r.sent && sent(main).length === 2 && sent(service).length === 1, counts());
    for (const how of ['fail', 'conflict', 'timeout408', 'redirect', 'reset', 'garbage']) {
      reset(); mode[main] = how;
      r = await send();
      check(`${main} ${how}: unknown, never sent again anywhere`, !r.sent && sent(main).length === 1 && sent(service).length === 0 && got.length === 1 && rows()[0].result === 'unknown', `${counts()} ${got.length} ${rows()[0]?.result}`);
    }
    reset(); mode[main] = 'slow-ok';
    r = await send();
    check(`${main} accepts but its answer never ends: sent once`, r.sent && got.length === 1 && r.ms < 9500, `${r.ms} ${counts()}`);
    reset(); mode[main] = 'slow-refuse';
    r = await send();
    check(`${main} refuses but its answer never ends: nothing is left for the backup`, !r.sent && sent(service).length === 0 && sent(main).length === 1 && r.ms >= 7500 && r.ms < 9500, `${r.ms} ${counts()}`);
  }

  check('main resend, backup ses', set({ service: 'resend', backup: 'ses' }).result === 'saved');
  reset(); mode.resend = 'hang';
  r = await send();
  check('a timeout is unknown: given up after 8 seconds, the backup not used', !r.sent && /timed out/.test(r.reason) && got.length === 1 && r.ms >= 7800 && r.ms < 9500, `${r.ms} ${counts()}`);
  reset(); mode.resend = 'refuse'; mode.ses = 'hang'; delay = 4000;
  r = await send();
  check('main and backup share the 8 seconds', !r.sent && counts() === '1,1' && r.ms >= 7800 && r.ms < 9500, `${r.ms} ${counts()}`);
  reset(); mode.resend = 'refuse'; delay = 7400;
  r = await send();
  check('with under a second left the backup is not started', !r.sent && counts() === '1,0', `${r.ms} ${counts()}`);
  reset();
  r = await send({}, { ...ENV, EMAIL_FROM: FROM, EMAIL_API_URL: `http://127.0.0.1:${CAPTURE_PORT}/emails` });
  check('nothing listening is a clear refusal: the backup sends', r.sent && r.backup && counts() === '0,1', counts());
  reset();
  const { RESEND_API_KEY: _k, ...noResend } = ENV;
  r = await send({}, { ...noResend, EMAIL_FROM: FROM });
  check('a main service with no key: the backup is used', r.sent && r.backup && counts() === '0,1');
  check('...and neither having one is "not configured"', (await send({}, { EMAIL_FROM: FROM })).reason === 'email sending is not configured');

  // batch through Resend with SES behind it
  const mails = ['a@example.org', 'b@example.org'].map((to) => ({ to, subject: 's', text: 't', html: 'h' }));
  const batchSend = () => E.postEmailBatch(mails, { ...ENV, EMAIL_FROM: FROM }, 'editorial');
  for (const [how, wantResend, wantSes, ok] of [['ok', 1, 0, 2], ['refuse', 1, 2, 2], ['fail', 1, 0, 0], ['reset', 1, 0, 0], ['redirect', 1, 0, 0], ['once:limit', 2, 0, 2], ['limit', 2, 2, 2]]) {
    reset(); mode.resend = how;
    const out = await batchSend();
    check(`batch ${how}: ${wantResend} batch request, ${wantSes} by the backup, ${ok} sent`, out.sent === ok && out.failed === 2 - ok && sent('resend').length === wantResend && sent('ses').length === wantSes && rows().length === 2, `${JSON.stringify(out)} ${counts()} ${rows().length}`);
  }

  // hourly limit
  check('a limit of 3 an hour', set({ backup: '', hourlyLimit: '3' }).result === 'saved');
  reset();
  const five = [];
  for (let i = 0; i < 5; i++) five.push(await send());
  check('the fourth editorial message is not sent', five.map((x) => x.sent).join() === 'true,true,true,false,false' && sent('resend').length === 3 && /hourly email limit/.test(five[3].reason), five.map((x) => x.sent).join());
  check('...and is listed as limited', rows().filter((x) => x.result === 'limited').length === 2);
  check('...people who sent stories are limited too', !(await send({ purpose: 'people' })).sent);
  check('a security message always goes out', (await send({ purpose: 'security' })).sent && (await send({ purpose: 'security' })).sent);
  check('...and is counted', w.prepare('SELECT COUNT(*) n FROM email_hour').get().n === 5);
  w.prepare('UPDATE email_hour SET at = at - 3600001').run();
  check('an hour later, messages go again', (await send()).sent);
  reset();
  let out = await E.postEmailBatch(['a', 'b', 'c', 'd', 'e'].map((x) => ({ to: `${x}@example.org`, subject: 's', text: 't', html: 'h' })), { ...ENV, EMAIL_FROM: FROM }, 'editorial');
  check('a batch is cut at the limit', out.sent === 3 && out.failed === 2 && sent('resend')[0].json.length === 3, JSON.stringify(out));
  reset();
  out = await E.postEmailBatch(['a', 'b', 'c', 'd', 'e'].map((x) => ({ to: `${x}@example.org`, subject: 's', text: 't', html: 'h' })), { ...ENV, EMAIL_FROM: FROM }, 'security');
  check('...but not a security batch', out.sent === 5 && out.failed === 0);
  check('the limit can be removed', set({ hourlyLimit: '' }).result === 'saved' && S.loadSettings().hourlyLimit === null);
  for (const bad of ['0', '-1', '1.5', '10001', 'ten']) check(`limit ${bad} is refused`, set({ hourlyLimit: bad }).result === 'invalid');

  // senders
  check('a backup equal to the service is refused', set({ backup: 'resend' }).result === 'invalid');
  check('an unknown service is refused', set({ service: 'sendmail' }).result === 'invalid' && set({ backup: 'sendmail' }).result === 'invalid');
  for (const [k, v] of [['general.name', 'A <b@example.org>'], ['general.name', 'Smith, J'], ['people.address', 'a@example.org, b@example.org'], ['security.replyTo', 'a@example.org\r\nBcc: x@example.org'], ['editorial.address', 'nobody']]) {
    const res = set({ [k]: v });
    check(`${k} ${JSON.stringify(v)} is refused without echoing it`, res.result === 'invalid' && !res.error.includes(v));
  }
  check('a stale version is a conflict', S.saveSettings({ 'general.name': 'X' }, 0, 7, 'ip').result === 'conflict');
  check('...and nothing changed is "unchanged"', set({ service: 'resend' }).result === 'unchanged');
  Sec.saveService(Sec.serviceDef('resend'), { api_key: RESEND_KEY, from: 'Saved Sender <saved@example.org>', reply_to: 'saved-reply@example.org' }, 0, 7, 'ip', {});
  const who = async (purpose, env = ENV) => { got.length = 0; await send({ purpose }, env); return `${got[0].json.from}|${got[0].json.reply_to}`; };
  reset();
  check('with no email settings senders, the sender saved on Connections is used', (await who('people')) === 'Saved Sender <saved@example.org>|saved-reply@example.org');
  set({ 'general.name': 'General', 'general.address': 'general@example.org', 'general.replyTo': 'general-reply@example.org' });
  set({ 'security.address': 'security@example.org', 'editorial.name': 'Editors', 'people.replyTo': 'people-reply@example.org' });
  check('security: its address, the general name and reply-to', (await who('security')) === 'General <security@example.org>|general-reply@example.org');
  check('editorial: its name, the general address', (await who('editorial')) === 'Editors <general@example.org>|general-reply@example.org');
  check('people: the general sender, its reply-to', (await who('people')) === 'General <general@example.org>|people-reply@example.org');
  got.length = 0; mode.resend = 'ok';
  await E.sendConfirmationEmail({ to: 'x@example.org', title: 't', id: 1 }, ENV);
  check('the confirmation email is from the people sender', got[0].json.reply_to === 'people-reply@example.org');
  check('the server’s EMAIL_FROM wins for every purpose', (await who('security', { ...ENV, EMAIL_FROM: FROM })).startsWith(FROM + '|') && (await who('editorial', { ...ENV, EMAIL_FROM: FROM })).startsWith(FROM + '|'));
  check('...and EMAIL_REPLY_TO', (await who('people', { ...ENV, EMAIL_REPLY_TO: 'server-reply@example.org' })).endsWith('|server-reply@example.org'));
  set({ 'general.name': '', 'general.address': '', 'general.replyTo': '', 'security.address': '', 'editorial.name': '', 'people.replyTo': '' });
  w.prepare("UPDATE email_settings SET config = json_set(config, '$.later', 'kept', '$.senders.later', 'kept')").run();
  set({ hourlyLimit: '900' });
  check('a newer release’s settings are kept on save', /"later":"kept"/.test(w.prepare('SELECT config c FROM email_settings').get().c.replace(/\s/g, '')) && JSON.parse(w.prepare('SELECT config c FROM email_settings').get().c).senders.later === 'kept');
  set({ hourlyLimit: '' });
  w.prepare("UPDATE email_settings SET config = '{\"service\":\"gone\",\"backup\":\"gone\",\"hourlyLimit\":\"x\",\"senders\":5}'").run();
  const lenient = S.loadSettings();
  check('unreadable parts read as the defaults', lenient.service === 'resend' && lenient.backup === '' && lenient.hourlyLimit === null && lenient.senders.general.name === '');

  // the list of messages
  reset();
  const now = Date.now();
  L.record('editorial', 'resend', 'accepted', { count: 700 });
  check('the list keeps the last 500', w.prepare('SELECT COUNT(*) n FROM email_log').get().n === 500);
  w.prepare('UPDATE email_log SET at = ? WHERE id % 2 = 0').run(now - 31 * 86400000);
  check('...and shows at most 50, none older than 30 days', L.recentMail().length === 50 && L.recentMail(1000).length === 250);
  L.pruneLog();
  check('...which are deleted', w.prepare('SELECT COUNT(*) n FROM email_log').get().n === 250);

  restore.forEach((f) => f());

  // nothing private stored or logged
  const stored = JSON.stringify(['email_settings', 'email_log', 'email_hour', 'audit_log'].map((t) => w.prepare(`SELECT * FROM ${t}`).all()));
  check('no recipient, subject, text or key in the email tables or the audit log', !/reader-private|victim-person|a@example\.org|subject words|body words/i.test(stored) && !stored.includes(RESEND_KEY) && !stored.includes(SES_SECRET));
  check('...the columns are only time, purpose, service and result', w.prepare('SELECT name FROM pragma_table_info(\'email_log\')').all().map((c) => c.name).join() === 'id,at,purpose,service,backup,result,status');
  check('...audit entries name fields only', w.prepare("SELECT detail FROM audit_log WHERE action = 'email.update'").all().every((a) => Object.keys(JSON.parse(a.detail)).join() === 'fields' && !/example\.org|General/.test(a.detail)));
  check('nothing was logged with an address, subject, body or key', !/example\.org|subject words|body words/i.test(seen.join('\n')) && !seen.join('\n').includes(RESEND_KEY), seen.join(' | ').slice(0, 300));
  const details = results.map((x) => x.detail).filter(Boolean);
  check('a service’s own words are cleaned of addresses and keys', details.length > 0 && details.every((x) => !x.includes('victim-person') && !x.includes(RESEND_KEY) && !x.includes(SES_ID) && x.length <= 200) && details.some((x) => x.includes('[address]') && x.includes('[redacted]')), details[0]);
  w.close();
}

// ================= (4) the screen =================
const PEOPLE = {};
const sha = (v) => createHash('sha256').update(v).digest('hex');
function addSession(userId, freshAt) {
  const t = randomBytes(32).toString('base64url'), now = Date.now();
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', sha(t), userId, now, now, now + 6 * 86400000, freshAt);
  return t;
}
function person(name, role, access, encrypt) {
  const now = Date.now();
  const id = Number(run('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', `${name}@example.org`, `Synthetic ${name}`, role, access, 'active', now, now, now).lastInsertRowid);
  run('INSERT INTO totp_credentials (user_id, secret_enc, confirmed_at, created_at) VALUES (?, ?, 1, 1)', id, encrypt(SECRET_32));
  if (access === 'section') run('INSERT INTO user_sections (user_id, section) VALUES (?, ?)', id, 'news');
  PEOPLE[name] = { id, token: addSession(id, now) };
}
const totp = () => new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(SECRET_32) }).generate();
const data = path.join(scratch, 'data');

async function start(env = {}, root = ROOT) {
  const clean = { ...process.env };
  for (const k of KEY_VARS) delete clean[k];
  delete clean.DATA_DIR;
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: root,
    env: { ...clean, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: data, SITE_URL: BASE, AUTH_SECRET, GDRIVE_SERVICE_ACCOUNT_JSON: '', GDRIVE_FOLDER_ID: '', AGENT_API_TOKEN: '', PUBLISH_TOKEN: '', NO_PROXY: 'localhost,127.0.0.1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => logs.push(String(d)));
  server.stderr.on('data', (d) => logs.push(String(d)));
  return until(async () => { try { await fetch(BASE + '/admin/login'); return true; } catch { return false; } });
}
async function stop() {
  if (!server) return;
  const s = server;
  server = undefined;
  const done = new Promise((r) => s.once('exit', r));
  s.kill();
  await done;
}
async function req(who, method, url, fields, { origin = BASE } = {}) {
  const headers = {};
  if (who) headers.Cookie = `__Host-imc_session=${PEOPLE[who].token}`;
  if (method !== 'GET') headers.Origin = origin;
  let body;
  if (fields) { body = new URLSearchParams(fields); headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers, body, redirect: 'manual' });
  const text = await res.text();
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith('__Host-imc_session='));
  if (who && cookie) PEOPLE[who].token = cookie.slice(cookie.indexOf('=') + 1).split(';')[0];
  return { status: res.status, text, loc: res.headers.get('location') ?? '', headers: res.headers };
}
const PAGE = '/admin/services/email';
const version = () => String(one('SELECT version v FROM email_settings')?.v ?? 0);
const save = (who, over = {}, opts) => req(who, 'POST', PAGE, { action: 'save', version: version(), page_user: String(PEOPLE[who]?.id ?? ''), service: 'resend', backup: '', hourlyLimit: '', ...over }, opts);
const testSend = (who, over = {}, opts) => req(who, 'POST', PAGE, { action: 'test', page_user: String(PEOPLE[who]?.id ?? ''), ...over }, opts);
const stale = (name) => { PEOPLE[name].token = addSession(PEOPLE[name].id, Date.now() - 3600_000); run('UPDATE totp_credentials SET last_used_step = 0 WHERE user_id = ?', PEOPLE[name].id); run('DELETE FROM login_attempts'); };

async function screen(encrypt) {
  db = openDatabase(data);
  db.exec('PRAGMA busy_timeout = 5000');
  runMigrations(db, ALL_MIGRATIONS);
  run("INSERT INTO app_state (key, value, updated_at) VALUES ('git_adopted_at', '1', 1)");
  person('admin', 'admin', 'full', encrypt);
  person('editor', 'editor', 'full', encrypt);
  person('sectioned', 'editor', 'section', encrypt);
  person('writer', 'editor', 'contributor', encrypt);
  const serverEnv = { ...RESEND, ...SES, EMAIL_FROM: FROM };
  check('built server starts', await start(serverEnv));
  got.length = 0; mode.resend = 'ok'; mode.ses = 'ok'; delay = 0;

  let r = await req('admin', 'GET', PAGE);
  check('the administrator sees Email', r.status === 200 && r.text.includes('Send a test to me') && r.text.includes('Nothing sent yet.'), String(r.status));
  check('...no-store, noindex', r.headers.get('cache-control') === 'no-store' && /noindex/.test(r.headers.get('x-robots-tag')));
  check('...plain form posts with a label for every field', (r.text.match(/<form method="post" action="\/admin\/services\/email"/g) ?? []).length === 2 && [...r.text.matchAll(/<(?:input(?![^>]*type="(?:hidden|submit)")|select)[^>]*\bid="([^"]+)"/g)].every(([, id]) => r.text.includes(`for="${id}"`)));
  check('...says the sender is set by the server and offers no sender fields', r.text.includes('set by the server') && r.text.includes('EMAIL_FROM') && !r.text.includes('name="general.address"') && r.text.includes('name="general.replyTo"'));
  check('...with the set-up steps and DNS records', ['DKIM', 'SPF', 'DMARC', 'sandbox'].every((w) => r.text.includes(w)));
  const connections = await req('admin', 'GET', '/admin/services');
  check('Connections links to it and takes the SES keys', connections.text.includes(`href="${PAGE}"`) && connections.text.includes('id="svc-ses"') && connections.text.includes('for="svc-ses-configuration_set"') && connections.text.includes('SES_ACCESS_KEY_ID'));

  const state = () => JSON.stringify([q('SELECT * FROM email_settings'), q("SELECT * FROM audit_log WHERE action LIKE 'email.%'"), got.length]);
  const empty = state();
  r = await req(null, 'GET', PAGE);
  check('signed out: sent to sign-in', r.status === 302 && r.loc === '/admin/login', `${r.status} ${r.loc}`);
  r = await save(null, { hourlyLimit: '5' });
  check('...and cannot post', r.status === 302 && state() === empty);
  for (const who of ['editor', 'sectioned', 'writer']) {
    const statuses = [(await req(who, 'GET', PAGE)).status, (await save(who, { hourlyLimit: '5' })).status, (await testSend(who)).status];
    check(`${who}: 403 for the page, saving and testing`, statuses.every((s) => s === 403) && state() === empty, statuses.join());
  }
  r = await save('admin', { hourlyLimit: '5' }, { origin: 'http://evil.invalid' });
  check('another origin is refused', r.status === 403 && state() === empty, String(r.status));
  check('...the test too', (await testSend('admin', {}, { origin: 'http://evil.invalid' })).status === 403 && state() === empty);
  r = await save('admin', { hourlyLimit: '5', page_user: String(PEOPLE.editor.id) });
  check('a form opened by someone else is refused', r.status === 409 && state() === empty);
  check('...the test too', (await testSend('admin', { page_user: String(PEOPLE.editor.id) })).status === 409 && state() === empty);
  r = await save('admin', { version: '9', hourlyLimit: '5' });
  check('a stale version is a conflict', r.status === 409 && r.text.includes('Someone else changed') && state() === empty, String(r.status));
  r = await save('admin', { hourlyLimit: 'many' });
  check('a refused value is said, keeping what was typed', r.status === 400 && r.text.includes('value="many"') && state() === empty, String(r.status));

  stale('admin');
  r = await save('admin', { hourlyLimit: '5' });
  check('saving without a fresh second factor is refused', r.status === 401 && state() === empty && r.text.includes('name="code"'), String(r.status));
  r = await save('admin', { hourlyLimit: '5', code: '000000' });
  check('...and with a wrong code', r.status === 401 && state() === empty);
  r = await save('admin', { backup: 'ses', hourlyLimit: '50', 'general.replyTo': 'reply@example.org', code: totp() });
  check('with a fresh code it is saved, answered with a 303', r.status === 303 && r.loc === `${PAGE}?n=saved` && one('SELECT version v FROM email_settings').v === 1, `${r.status} ${r.loc}`);
  r = await req('admin', 'GET', r.loc);
  check('...and shown', r.text.includes('Saved.') && /<option value="ses" selected[^>]*>/.test(r.text) && r.text.includes('value="reply@example.org"'));

  db.prepare("INSERT INTO email_log (at, purpose, service, backup, result) VALUES (?, 'people', 'resend', 0, 'limited')").run(Date.now());
  check('a message the limit stopped is said above the list', /id="mail-missed"[^>]*>\s*1 message was/.test((await req('admin', 'GET', PAGE)).text));
  run('DELETE FROM email_log');
  r = await testSend('admin', { to: 'someone-else@example.org', email: 'someone-else@example.org' });
  check('the test goes to the administrator’s own address only', r.status === 303 && r.loc === `${PAGE}?n=tested` && got.length === 1 && got[0].json.to.join() === 'admin@example.org' && got[0].json.reply_to === 'reply@example.org', `${r.status} ${got[0]?.json?.to}`);
  r = await req('admin', 'GET', r.loc);
  check('...and is listed', r.text.includes('accepted by the service') && r.text.includes('Test message') && r.text.includes('data-result="accepted"'));
  got.length = 0; mode.resend = 'refuse';
  r = await testSend('admin');
  check('refused by the main service: the backup sends the test', r.status === 303 && r.loc === `${PAGE}?n=tested-backup` && sent('ses').length === 1 && sent('ses')[0].signed, `${r.status} ${r.loc}`);
  got.length = 0; mode.ses = 'refuse';
  r = await testSend('admin');
  check('refused by both: said in plain words, the service’s words cleaned', r.status === 502 && r.text.includes('answered 403') && r.text.includes('[address]') && !r.text.includes('victim-person') && !r.text.includes(SES_ID), String(r.status));
  got.length = 0; mode.resend = 'fail'; mode.ses = 'ok';
  r = await testSend('admin');
  check('an unclear answer is not sent again', r.status === 502 && counts2() === '1,0', counts2());
  mode.resend = 'ok';
  check('the fifth test is allowed', (await testSend('admin')).status === 303);
  got.length = 0;
  r = await testSend('admin');
  check('the sixth in an hour is not', r.status === 429 && got.length === 0, String(r.status));

  r = await req('admin', 'GET', PAGE);
  const list = r.text.slice(r.text.indexOf('id="mail-recent"'));
  check('the list says what happened, and holds no address', list.includes('No clear answer') && list.includes('Refused, not sent (answer 403)') && !list.includes('@'), list.slice(0, 200));
  check('audit: ids, results and field names only', q("SELECT detail FROM audit_log WHERE action LIKE 'email.%'").every((a) => !a.detail.includes('@')));
  check('server logs hold no address or key', !/example\.org/.test(logs.join('')) && !logs.join('').includes(SES_SECRET) && !logs.join('').includes(RESEND_KEY), logs.join('').slice(0, 300));

  // the dashboard's invitation goes through the chosen service
  got.length = 0; mode.resend = 'ok';
  await save('admin', { service: 'ses', backup: '', code: totp() });
  stale('admin'); run('UPDATE sessions SET fresh_at = ? WHERE user_id = ?', Date.now(), PEOPLE.admin.id);
  r = await save('admin', { service: 'ses', backup: '' });
  await req('admin', 'POST', '/admin/editors', { action: 'invite', name: 'Synthetic Invitee', email: 'invitee@example.org', role: 'contributor' });
  check('an invitation is sent by the service in use', await until(() => sent('ses').some((x) => x.json.Destination.ToAddresses.join() === 'invitee@example.org'), 5000), counts2());
  await stop();

  // Only one kind of message has a sender: the others are named, not dropped in silence.
  run("UPDATE email_settings SET config = ?", JSON.stringify({ service: 'ses', backup: '', senders: { editorial: { address: 'news@example.org' } } }));
  check('the server starts with no sender of its own', await start({ ...SES }));
  r = await req('admin', 'GET', PAGE);
  const warned = /id="mail-no-sender"[^>]*>([^<]*)</.exec(r.text)?.[1] ?? '';
  check('kinds of message with no sender address are named', r.status === 200 && warned.includes('Invitations and security') && warned.includes('People who sent stories') && !warned.includes('Editorial'), warned);
  await stop();
  run("UPDATE email_settings SET config = ?", JSON.stringify({ service: 'resend', backup: '' }));

  if (process.env.OLD_ROOT) {
    got.length = 0;
    check('the previous release starts on the newer database', await start(serverEnv, process.env.OLD_ROOT), logs.join('').slice(-500));
    r = await req('admin', 'GET', '/admin/services');
    check('...and its Connections screen works', r.status === 200, String(r.status));
    await req('admin', 'POST', '/admin/editors', { action: 'invite', name: 'Synthetic Old', email: 'old@example.org', role: 'contributor' });
    check('...and it sends with Resend', await until(() => sent('resend').some((x) => x.json?.to?.join() === 'old@example.org'), 5000), counts2());
    await stop();
  }
  db.close();
}
const counts2 = () => `${sent('resend').length},${sent('ses').length}`;

try {
  vite = await createServer({ configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  await startMock();
  section('AWS test vectors');
  await vectors();
  section('migration');
  migration();
  section('sending');
  await sending();
  section('screen');
  process.env.AUTH_SECRET = AUTH_SECRET;
  const { encryptSecret } = await vite.ssrLoadModule('/src/lib/auth/secret.ts');
  await screen(encryptSecret);
} catch (err) {
  fails++;
  console.log('FAIL  crashed:', err);
} finally {
  await stop();
  mock?.closeAllConnections();
  mock?.close();
  await vite?.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
