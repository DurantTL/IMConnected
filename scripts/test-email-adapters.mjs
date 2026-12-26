#!/usr/bin/env node
// Microsoft 365, Google Workspace and SMTP (issue #287): the message builder, the blocked addresses, what becomes of a
// message at every failure point (as the main service and as the backup, counting what the mocks received, so nothing is
// sent twice), access tokens, and the screens on the BUILT server. Everything is a local mock: the RSA keys and the
// certificate authority are made here, the addresses are example ones, and nothing real is contacted. Needs openssl.
//   npm run build
//   node scripts/test-email-adapters.mjs      # from the repo root; PORT (default 5831) and the three after it
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, createPublicKey, createVerify, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer } from 'vite';
import { TOTP, Secret } from 'otpauth';
import { openDatabase, runMigrations, readMigrationsFromDir } from '../src/lib/db/db-core.mjs';

process.env.PHOTO_TWINS_DELAY_MS ||= '3600000';
const ROOT = process.cwd();
const PORT = Number(process.env.PORT || 5831);
const HTTP_PORT = PORT + 1;
const SMTP_PORT = PORT + 2;
const SMTPS_PORT = PORT + 3;
const BASE = `http://localhost:${PORT}`;
const MOCK = `http://127.0.0.1:${HTTP_PORT}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'imc-adapters-'));
const AUTH_SECRET = 'synthetic-adapter-auth-' + 'a'.repeat(40);
const SECRET_32 = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const ALL_MIGRATIONS = readMigrationsFromDir(path.join(ROOT, 'src/lib/db/migrations'));

const TENANT = '11111111-2222-3333-4444-555555555555';
const CLIENT = '66666666-7777-8888-9999-000000000000';
const MS_SECRET = 'madeUpMsSecret~Kp9.Lm2Xv8RtQw3';
const SMTP_PASSWORD = 'madeUp smtp pass Zk9Lm2';
const RESEND_KEY = 're_madeUpKeyAdapters_7Qw3Zk9';
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const keyFile = (privateKey = rsa.privateKey) => JSON.stringify({ type: 'service_account', private_key_id: 'madeup1', private_key: privateKey, client_email: 'mailer@made-up.iam.example.com', token_uri: 'https://evil.invalid/token' });
const KEY_LINES = rsa.privateKey.split('\n').filter((l) => l && !l.startsWith('-'));
const FROM = 'Synthetic News <news@example.org>';

let passes = 0, fails = 0;
const check = (name, ok, extra = '') => {
  if (ok) passes++;
  else { fails++; console.log(`FAIL  ${name}${extra ? `  (${extra})` : ''}`); }
};
const section = (name) => console.log(`-- ${name} (${passes} passed, ${fails} failed so far)`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(50); } return false; }

// ================= certificates =================
const ssl = (...args) => execFileSync('openssl', args, { cwd: scratch, stdio: 'pipe' });
function makeCa(name) {
  ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.pem`, '-days', '2', '-subj', `/CN=Made up ${name}`, '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign');
}
function makeCert(ca, name, host) {
  ssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', `/CN=${host}`);
  fs.writeFileSync(path.join(scratch, `${name}.ext`), `subjectAltName=DNS:${host}\nbasicConstraints=CA:FALSE\n`);
  ssl('x509', '-req', '-in', `${name}.csr`, '-CA', `${ca}.pem`, '-CAkey', `${ca}.key`, '-CAcreateserial', '-out', `${name}.pem`, '-days', '2', '-extfile', `${name}.ext`);
  return { key: fs.readFileSync(path.join(scratch, `${name}.key`)), cert: fs.readFileSync(path.join(scratch, `${name}.pem`)) };
}
makeCa('ca');
makeCa('stranger');
const certs = { good: makeCert('ca', 'good', 'mail.test.example'), otherName: makeCert('ca', 'other', 'other.test.example'), untrusted: makeCert('stranger', 'untrusted', 'mail.test.example') };
const CA_FILE = path.join(scratch, 'ca.pem');

// ================= the HTTP mock: Microsoft, Google and Resend =================
const mode = { resend: 'ok', graph: 'ok', gmail: 'ok', mstoken: 'ok', gtoken: 'ok' };
const got = [];
let tokenNumber = 0, expiresIn = 3600;
const sent = (service) => got.filter((g) => g.service === service);
const messages = () => got.filter((g) => ['graph', 'gmail', 'resend'].includes(g.service));
let httpMock;
function startHttp() {
  httpMock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const service = req.url.startsWith('/ms-token') ? 'mstoken' : req.url.startsWith('/g-token') ? 'gtoken' : req.url.startsWith('/graph') ? 'graph' : req.url.startsWith('/gmail') ? 'gmail' : 'resend';
      got.push({ service, path: req.url, headers: req.headers, body, at: Date.now() });
      let how = mode[service];
      if (how.startsWith('once:')) { mode[service] = 'ok'; how = how.slice(5); }
      const answer = (status, data, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(data === undefined ? '' : JSON.stringify(data)); };
      if (how === 'slow') { await sleep(300); how = 'ok'; }
      if (how === 'ok') {
        if (service === 'mstoken' || service === 'gtoken') return answer(200, { token_type: 'Bearer', access_token: `madeUpToken-${++tokenNumber}-zZ9kLm2Xv8`, expires_in: expiresIn });
        if (service === 'graph') return answer(202);
        return answer(200, { id: 'mock' });
      }
      const echo = `${MS_SECRET} ${req.headers.authorization ?? ''} ${body.slice(0, 120)} ${KEY_LINES[2]} victim-person@example.org`;
      if (how === 'refuse') return answer(403, service.endsWith('token') ? { error: 'invalid_client', error_description: `Bad key ${echo}` } : { error: { code: 'ErrorSendAsDenied', message: `Denied ${echo}` } });
      if (how === 'bad') return answer(400, { error: { message: 'mock bad request' } });
      if (how === 'unauthorized') return answer(401, { error: { message: 'token expired' } });
      if (how === 'limit') return answer(429, { error: { message: 'slow down' } }, { 'retry-after': '1' });
      if (how === 'fail') return answer(500, { error: { message: 'mock failure' } });
      if (how === 'redirect') return answer(307, {}, { Location: `${MOCK}/redirected` });
      if (how === 'reset') return req.socket.destroy();
      if (how === 'empty') return answer(200, {});
      if (how === 'hang') return;
    });
  });
  return new Promise((r) => httpMock.listen(HTTP_PORT, '127.0.0.1', r));
}

// ================= the SMTP mock =================
/** How it behaves: `at` is the step that goes wrong, `how` what it does there. */
const smtpMode = {};
const mail = { sessions: 0, delivered: [], commands: [] };
const smtpReset = (over = {}) => {
  for (const k of Object.keys(smtpMode)) delete smtpMode[k];
  Object.assign(smtpMode, { at: '', how: '', auth: 'PLAIN LOGIN', starttls: true, cert: 'good' }, over);
  mail.sessions = 0; mail.delivered.length = 0; mail.commands.length = 0;
};
smtpReset();
function session(socket, secure) {
  let buffer = '', data = null, state = 'command', login = 0;
  const say = (line) => socket.writable && socket.write(`${line}\r\n`);
  /** Does this step go wrong? */
  const trouble = (step, ok) => {
    if (smtpMode.at !== step) return say(ok);
    const how = smtpMode.how;
    if (how === 'drop') return socket.destroy();
    if (how === 'end') return socket.end();
    if (how === 'hang') return;
    if (how === 'garbage') return say('not an answer');
    say(`${how} no: ${SMTP_PASSWORD} ${Buffer.from(SMTP_PASSWORD).toString('base64')} victim-person@example.org`);
  };
  const handle = () => {
    for (;;) {
      if (state === 'data') {
        const end = buffer.indexOf('\r\n.\r\n');
        if (end < 0) { data = buffer; return; }
        const raw = buffer.slice(0, end + 2);
        mail.delivered.push({ raw: raw.replace(/^\.\./gm, '.'), stuffed: raw, secure });
        buffer = buffer.slice(end + 5);
        state = 'command';
        trouble('dot', '250 2.0.0 queued');
        continue;
      }
      const end = buffer.indexOf('\r\n');
      if (end < 0) return;
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      mail.commands.push({ line, secure });
      const verb = line.split(' ')[0].toUpperCase();
      if (login === 1) { login = 2; trouble('password', '334 UGFzc3dvcmQ6'); continue; }
      if (login === 2) { login = 0; trouble('auth', '235 ok'); continue; }
      if (verb === 'EHLO') {
        const offers = [...(!secure && smtpMode.starttls ? ['STARTTLS'] : []), ...(smtpMode.auth ? [`AUTH ${smtpMode.auth}`] : []), '8BITMIME'];
        trouble(secure ? 'ehlo2' : 'ehlo', ['250-mock', ...offers.map((o, i) => `250${i === offers.length - 1 ? ' ' : '-'}${o}`)].join('\r\n'));
      } else if (verb === 'STARTTLS') {
        if (smtpMode.at === 'starttls') { trouble('starttls', ''); continue; }
        socket.removeListener('data', read);
        // An attacker in the middle would put text behind the answer, before TLS starts.
        socket.write(smtpMode.how === 'inject' ? '220 go\r\n250 injected\r\n' : '220 go\r\n');
        const secured = new tls.TLSSocket(socket, { isServer: true, ...certs[smtpMode.cert] });
        secured.on('error', () => {});
        session(secured, true);
        return;
      } else if (verb === 'AUTH') {
        if (/^AUTH LOGIN$/i.test(line)) { login = 1; trouble('login', '334 VXNlcm5hbWU6'); } else trouble('auth', '235 ok');
      } else if (verb === 'MAIL') trouble('mail', '250 ok');
      else if (verb === 'RCPT') trouble('rcpt', '250 ok');
      else if (verb === 'DATA') {
        if (smtpMode.at === 'data') { trouble('data', ''); continue; }
        state = 'data';
        say('354 go on');
        // Gone, or giving up, before the message has been written.
        if (smtpMode.at === 'body') { if (smtpMode.how === 'drop') socket.destroy(); else if (smtpMode.how === 'early') say('552 too big'); }
      } else if (verb === 'QUIT') trouble('quit', '221 bye');
      else say('500 unknown');
    }
  };
  const read = (chunk) => { buffer += chunk.toString('latin1'); handle(); };
  socket.on('data', read);
  socket.on('error', () => {});
  return { greet: () => trouble('greeting', '220 mock ready') };
}
let smtpServer, smtpsServer;
const open = new Set();
function startSmtp() {
  const track = (s) => { open.add(s); s.on('close', () => open.delete(s)); };
  smtpServer = net.createServer((s) => { track(s); mail.sessions++; session(s, false).greet(); });
  smtpsServer = net.createServer((s) => {
    track(s);
    mail.sessions++;
    const secured = new tls.TLSSocket(s, { isServer: true, ...certs[smtpMode.cert] });
    secured.on('error', () => {});
    const one = session(secured, true);
    secured.once('secure', one.greet);
  });
  return Promise.all([new Promise((r) => smtpServer.listen(SMTP_PORT, '127.0.0.1', r)), new Promise((r) => smtpsServer.listen(SMTPS_PORT, '127.0.0.1', r))]);
}

// ================= (1) the message =================
const unwords = (v) => v.replace(/\r\n /g, ' ').replace(/\?=\s+=\?/g, '?==?').replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_, b) => Buffer.from(b, 'base64').toString('utf8'));
const unqp = (v) => Buffer.from(v.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
function read(raw) {
  const [head, ...rest] = raw.split('\r\n\r\n');
  const headers = {};
  for (const line of head.replace(/\r\n[ \t]+/g, (m) => `\u0000${m.slice(3)}`).split('\r\n')) {
    const i = line.indexOf(':');
    headers[line.slice(0, i).toLowerCase()] = line.slice(i + 2).replace(/\u0000/g, '\r\n ');
  }
  const body = rest.join('\r\n\r\n');
  const boundary = /boundary="([^"]+)"/.exec(headers['content-type'])?.[1];
  const parts = body.split(`--${boundary}`).slice(1, -1).map((p) => unqp(p.slice(p.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, '')));
  return { headers, names: Object.keys(headers), parts };
}

function mimeChecks(M, G) {
  const base = { from: FROM, replyTo: 'reply@example.org', to: 'reader@example.org', subject: 'Plain subject', text: 'Hello\nthere', html: '<p>Hello</p>' };
  let out = M.buildMessage(base);
  let m = read(out.raw);
  check('headers: date, from, to, reply-to, subject, id, version, type and nothing else', m.names.join() === 'date,from,to,reply-to,subject,message-id,mime-version,content-type', m.names.join());
  check('...no bare CR or LF', !/\r(?!\n)|(?<!\r)\n/.test(out.raw));
  check('...the message id uses the sender’s domain', /^<[0-9a-f]+@example\.org>$/.test(m.headers['message-id']));
  check('...two parts, text then html', m.headers['content-type'].startsWith('multipart/alternative') && m.parts[0] === 'Hello\r\nthere' && m.parts[1] === '<p>Hello</p>', JSON.stringify(m.parts));
  const nasty = 'Été 日本語 🎉 '.repeat(30) + '\r\nBcc: victim@example.org\r\n\r\nbody';
  out = M.buildMessage({ ...base, subject: nasty, from: 'Équipe "à" 日本語 <news@exämple.org>', text: `=_ boundary --=_x\n.\n..dots\nlong ${'x'.repeat(3000)} é  \n`, html: nasty });
  m = read(out.raw);
  check('a subject with line breaks adds no header', m.names.join() === 'date,from,to,reply-to,subject,message-id,mime-version,content-type' && !/^bcc:/im.test(out.raw.split('\r\n\r\n')[0]), m.names.join());
  check('...and reads back, on one line', unwords(m.headers.subject).replace(/\s+/g, '') === nasty.replace(/\r\n/g, ' ').replace(/\s+/g, '').slice(0, unwords(m.headers.subject).replace(/\s+/g, '').length) && unwords(m.headers.subject).includes('Été 日本語 🎉'));
  const head = out.raw.split('\r\n\r\n')[0];
  check('...header lines are ASCII and short, encoded words at most 75', /^[\x20-\x7e\r\n]*$/.test(head) && head.split('\r\n').every((l) => l.length <= 100) && (head.match(/=\?UTF-8\?B\?[^?]*\?=/g) ?? []).every((w) => w.length <= 75));
  check('...body lines are at most 76 and the text survives', out.raw.split('\r\n\r\n').slice(1).join('\r\n\r\n').split('\r\n').every((l) => l.length <= 76) && m.parts[0].includes('..dots') && m.parts[0].includes(`long ${'x'.repeat(3000)} é  `) && m.parts.length === 2);
  check('...a domain outside ASCII becomes punycode', m.headers.from.includes('<news@xn--exmple-cua.org>'), m.headers.from);
  check('a name with specials is quoted', M.addressValue({ name: 'J. "Q" Smith', address: 'a@example.org' }) === '"J. \\"Q\\" Smith"\r\n <a@example.org>', M.addressValue({ name: 'J. "Q" Smith', address: 'a@example.org' }));
  check('...one that looks like an encoded word is encoded again', !M.addressValue({ name: '=?UTF-8?B?eA==?=', address: 'a@example.org' }).startsWith('=?UTF-8?B?eA'));
  for (const bad of ['a@example.org\r\nBcc: b@example.org', 'a@example.org, b@example.org', 'a@example.org> <b@example.org', 'a b@example.org', '<a@example.org>extra', 'é@example.org', 'a@b@example.org', 'a@example.org\u2028x', 'nobody', `${'a'.repeat(65)}@example.org`, 'a@exa%mple.org', '']) {
    check(`address ${JSON.stringify(bad.slice(0, 40))} is not used`, M.parseAddress(bad) === null && M.buildMessage({ ...base, to: bad }) === null);
  }
  check('...nor as sender or reply-to', M.buildMessage({ ...base, from: 'x\r\n <a@example.org>' }) === null && M.buildMessage({ ...base, replyTo: 'a@example.org\nx' }) === null);
  check('dot-stuffing and line ends', G.dotStuff('.a\nb\r.\r\n..c') === '..a\r\nb\r\n..\r\n...c\r\n', JSON.stringify(G.dotStuff('.a\nb\r.\r\n..c')));
}

// ================= (2) addresses =================
function addresses(N) {
  for (const a of ['127.0.0.1', '127.9.9.9', '0.0.0.0', '10.1.2.3', '100.64.0.1', '100.100.100.200', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '192.0.0.192', '198.18.0.1', '224.0.0.1', '239.1.1.1', '255.255.255.255', '240.0.0.1', '168.63.129.16',
    '::', '::1', 'fe80::1', 'fe80::1%eth0', 'fc00::1', 'fd00:ec2::254', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe', '64:ff9b::127.0.0.1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::1', '::127.0.0.1', '2001:db8::1', '2002:7f00:1::', '2001::1', '100::1', 'not-an-address', '']) {
    check(`${a || '(empty)'} is blocked`, !N.publicAddress(a));
  }
  for (const a of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700::1111', '::ffff:8.8.8.8', '64:ff9b::8.8.8.8']) check(`${a} is allowed`, N.publicAddress(a));
  for (const h of ['localhost', '127.0.0.1', '2130706433', '0x7f.1', '127.1', 'mail.0x7f000001', '[::1]', '::1', 'mail_x.example.org', 'mail.example.org.', 'a b.example.org', 'mail.example.org\r\n']) check(`host ${JSON.stringify(h)} is not a server name`, !N.HOST_NAME.test(h));
  for (const h of ['smtp.example.org', 'smtp-relay.gmail.com', 'mail.xn--p1ai']) check(`host ${h} is a server name`, N.HOST_NAME.test(h));
}

// ================= (3) sending, in process =================
const RESEND = { RESEND_API_KEY: RESEND_KEY, EMAIL_API_URL: `${MOCK}/emails` };
const MS = { MSMAIL_TENANT_ID: TENANT, MSMAIL_CLIENT_ID: CLIENT, MSMAIL_CLIENT_SECRET: MS_SECRET, MSMAIL_MAILBOX: 'stories@example.org', MSMAIL_TOKEN_URL: `${MOCK}/ms-token`, MSMAIL_API_URL: `${MOCK}/graph` };
const GO = { GMAIL_SERVICE_ACCOUNT_JSON: Buffer.from(keyFile()).toString('base64'), GMAIL_MAILBOX: 'stories@example.org', GMAIL_TOKEN_URL: `${MOCK}/g-token`, GMAIL_API_URL: `${MOCK}/gmail` };
const SM = { SMTP_HOST: 'mail.test.example', SMTP_PORT: String(SMTP_PORT), SMTP_USER: 'mailer@example.org', SMTP_PASSWORD, SMTP_TLS: 'starttls', SMTP_TEST_ADDRESS: '127.0.0.1', SMTP_TEST_CA: CA_FILE };
const ENV = { ...RESEND, ...MS, ...GO, ...SM, EMAIL_FROM: FROM };
const seen = [];

async function sending(mods) {
  const { E, S, Sec, Smtp, M } = mods;
  const w = openDatabase(process.env.DATA_DIR);
  w.exec('PRAGMA busy_timeout = 5000');
  const set = (input) => S.saveSettings(input, w.prepare('SELECT version v FROM email_settings').get()?.v ?? 0, 7, '127.0.0.1');
  const rows = () => w.prepare('SELECT * FROM email_log ORDER BY id').all();
  const results = [];
  const reset = (smtp = {}) => { got.length = 0; for (const k of Object.keys(mode)) mode[k] = 'ok'; expiresIn = 3600; smtpReset(smtp); w.exec('DELETE FROM email_hour'); w.exec('DELETE FROM email_log'); };
  let message = 0;
  const send = async (env = ENV, over = {}) => {
    const t = Date.now();
    const r = await E.postEmail({ to: 'reader-private@example.org', purpose: 'editorial', subject: `Synthetic subject words ${++message}`, text: 'Synthetic body words\n.\n..', html: '<p>Synthetic body words</p>', ...over }, env);
    results.push(r);
    return { ...r, ms: Date.now() - t };
  };
  /** How often the service was handed the message. */
  const handed = (service) => (service === 'smtp' ? mail.delivered.length : sent({ microsoft: 'graph', google: 'gmail', resend: 'resend' }[service]).length);
  const use = (main, backup = '') => check(`main ${main}, backup ${backup || 'none'}`, ['saved', 'unchanged'].includes(set({ service: main, backup }).result));
  /** Changed settings: a token no earlier test has had. */
  let n = 0;
  const fresh = () => ({ ...ENV, MSMAIL_CLIENT_ID: `66666666-7777-8888-9999-${String(++n).padStart(12, '0')}`, GMAIL_MAILBOX: `box${n}@example.org` });

  // ---------- what each one sends ----------
  use('microsoft');
  reset();
  let env = fresh();
  let r = await send(env);
  const form = new URLSearchParams(sent('mstoken')[0]?.body);
  check('Microsoft: a token by client credentials, then one sendMail', r.sent && sent('mstoken').length === 1 && handed('microsoft') === 1 && form.get('grant_type') === 'client_credentials' && form.get('client_id') === env.MSMAIL_CLIENT_ID && form.get('client_secret') === MS_SECRET && form.get('scope') === 'https://graph.microsoft.com/.default', JSON.stringify(r));
  const g = JSON.parse(sent('graph')[0]?.body ?? '{}');
  check('...to the mailbox, not kept in Sent Items', sent('graph')[0].path === '/graph/users/stories%40example.org/sendMail' && g.saveToSentItems === false && /^Bearer madeUpToken-/.test(sent('graph')[0].headers.authorization));
  check('...with sender, recipient, reply-to, subject and HTML, no Bcc', g.message.from.emailAddress.address === 'news@example.org' && g.message.from.emailAddress.name === 'Synthetic News' && g.message.toRecipients.length === 1 && g.message.replyTo.length === 1 && g.message.body.contentType === 'HTML' && g.message.body.content.includes('body words') && !('bccRecipients' in g.message));
  check('...recorded with its status', rows()[0].result === 'accepted' && rows()[0].status === 202);
  for (const bad of ['common', 'organizations', 'consumers', '', 'x.onmicrosoft.com', '9188040d-6c67-4c5b-b112-36a304b66dad']) {
    reset();
    r = await send({ ...env, MSMAIL_TENANT_ID: bad });
    check(`tenant ${JSON.stringify(bad)} is not used`, !r.sent && got.length === 0, r.reason);
  }

  use('google');
  reset();
  env = fresh();
  r = await send(env);
  const jwt = new URLSearchParams(sent('gtoken')[0]?.body).get('assertion').split('.');
  const claims = JSON.parse(Buffer.from(jwt[1], 'base64url'));
  check('Google: a signed request for a token', r.sent && createVerify('RSA-SHA256').update(`${jwt[0]}.${jwt[1]}`).verify(createPublicKey(rsa.publicKey), Buffer.from(jwt[2], 'base64url')), JSON.stringify(r));
  check('...for the mailbox, the one scope, and Google’s own audience whatever the key file says', claims.sub === env.GMAIL_MAILBOX && claims.scope === 'https://www.googleapis.com/auth/gmail.send' && claims.aud === 'https://oauth2.googleapis.com/token' && claims.iss === 'mailer@made-up.iam.example.com' && claims.exp - claims.iat <= 3600);
  const raw = Buffer.from(JSON.parse(sent('gmail')[0].body).raw, 'base64url').toString('utf8');
  check('...the message itself to users/me', sent('gmail')[0].path === '/gmail/users/me/messages/send' && read(raw).headers.to === 'reader-private@example.org' && read(raw).parts.length === 2 && /^[A-Za-z0-9_-]+$/.test(JSON.parse(sent('gmail')[0].body).raw));
  reset();
  r = await send({ ...env, GMAIL_SERVICE_ACCOUNT_JSON: keyFile() });
  check('...the key file may be given as JSON too', r.sent && handed('google') === 1, r.reason);

  use('smtp');
  for (const [tlsMode, port] of [['starttls', SMTP_PORT], ['tls', SMTPS_PORT]]) {
    reset();
    r = await send({ ...ENV, SMTP_TLS: tlsMode, SMTP_PORT: String(port) });
    const d = mail.delivered[0];
    check(`SMTP ${tlsMode}: delivered once, inside TLS`, r.sent && mail.delivered.length === 1 && d.secure, JSON.stringify(r));
    check('...nothing private before TLS', mail.commands.every((c) => c.secure || /^(EHLO example\.org|STARTTLS)$/.test(c.line)), mail.commands.filter((c) => !c.secure).map((c) => c.line).join());
    check('...envelope, sign-in and dot-stuffed data', mail.commands.some((c) => c.line === 'MAIL FROM:<news@example.org>') && mail.commands.some((c) => c.line === 'RCPT TO:<reader-private@example.org>') && mail.commands.some((c) => c.line === `AUTH PLAIN ${Buffer.from(`\0mailer@example.org\0${SMTP_PASSWORD}`).toString('base64')}`) && read(d.raw).parts[0].endsWith('\r\n.\r\n..'), JSON.stringify(read(d.raw).parts[0]));
    check('...QUIT follows', await until(() => mail.commands.some((c) => c.line === 'QUIT'), 2000));
    check('...and the connection is closed', await until(() => open.size === 0, 4000), String(open.size));
  }
  reset({ auth: 'LOGIN' });
  r = await send();
  check('SMTP: LOGIN when PLAIN is not offered', r.sent && mail.delivered.length === 1 && mail.commands.some((c) => c.line === 'AUTH LOGIN' && c.secure), r.reason);

  // ---------- the three result classes, as main and as backup ----------
  const clean = () => !mail.commands.some((c) => !c.secure && /AUTH|MAIL|RCPT|DATA/.test(c.line));
  for (const http of ['microsoft', 'google']) {
    const api = http === 'microsoft' ? 'graph' : 'gmail';
    const tok = http === 'microsoft' ? 'mstoken' : 'gtoken';
    use(http, 'resend');
    for (const how of ['refuse', 'bad']) {
      reset(); mode[api] = how;
      r = await send(fresh());
      check(`${http} ${how}: refused, the backup sends it once`, r.sent && r.backup && handed(http) === 1 && handed('resend') === 1, `${handed(http)},${handed('resend')}`);
    }
    for (const how of ['fail', 'reset', 'redirect']) {
      reset(); mode[api] = how;
      r = await send(fresh());
      check(`${http} ${how}: unknown, never sent again`, !r.sent && handed(http) === 1 && handed('resend') === 0 && messages().length === 1 && rows()[0].result === 'unknown', `${messages().length} ${rows()[0]?.result}`);
    }
    reset(); mode[api] = 'once:limit';
    r = await send(fresh());
    check(`${http} too many requests once: retried there`, r.sent && handed(http) === 2 && handed('resend') === 0 && sent(tok).length === 1);
    reset(); mode[api] = 'hang';
    r = await send(fresh());
    check(`${http} no answer: unknown after 8 seconds, the backup not used`, !r.sent && messages().length === 1 && r.ms >= 7500 && r.ms < 9500, `${r.ms} ${messages().length}`);
    for (const how of ['refuse', 'fail', 'reset', 'empty']) {
      reset(); mode[tok] = how;
      r = await send(fresh());
      check(`${http} token ${how}: nothing was sent, so the backup sends`, r.sent && r.backup && handed(http) === 0 && handed('resend') === 1 && sent(tok).length === 1, `${handed(http)},${handed('resend')} ${r.reason}`);
    }
    reset(); mode[tok] = 'hang';
    env = fresh();
    r = await send(env);
    check(`${http} token never answers: given up in time for the backup to send`, r.sent && r.backup && handed(http) === 0 && handed('resend') === 1 && r.ms < 6500, `${r.ms} ${r.reason}`);
    await sleep(300);

    use('resend', http);
    reset(); mode.resend = 'refuse';
    r = await send(fresh());
    check(`${http} as backup accepts`, r.sent && r.backup && handed(http) === 1 && handed('resend') === 1);
    for (const how of ['refuse', 'fail', 'reset']) {
      reset(); mode.resend = 'refuse'; mode[api] = how;
      r = await send(fresh());
      check(`${http} as backup ${how}: one each, no more`, !r.sent && handed(http) === 1 && handed('resend') === 1 && rows()[0].result === (how === 'refuse' ? 'refused' : 'unknown'), `${handed(http)} ${rows()[0]?.result}`);
    }
    for (const how of ['fail', 'reset']) {
      reset(); mode.resend = how;
      r = await send(fresh());
      check(`resend ${how}: ${http} as backup is not used`, !r.sent && handed(http) === 0 && handed('resend') === 1);
    }

    // ---------- tokens ----------
    use(http, 'resend');
    reset();
    env = fresh();
    await send(env); await send(env);
    check(`${http}: one token for two messages`, sent(tok).length === 1 && handed(http) === 2);
    reset(); mode[tok] = 'slow';
    env = fresh();
    const five = await Promise.all([1, 2, 3, 4, 5].map(() => send(env)));
    check(`${http}: messages at once share one request for it`, five.every((x) => x.sent) && sent(tok).length === 1 && handed(http) === 5, `${sent(tok).length}`);
    reset(); mode[api] = 'once:refuse';
    env = fresh();
    r = await send(env);
    check(`${http}: a message refused for want of permission is not sent there again`, handed(http) === 1 && sent(tok).length === 1 && r.backup);
    r = await send(env);
    check(`${http}: ...and the next one gets a new token, which can hold the permission allowed meanwhile`, r.sent && !r.backup && sent(tok).length === 2, `${sent(tok).length}`);
    reset(); expiresIn = 1;
    env = fresh();
    await send(env);
    await sleep(700);
    await send(env);
    check(`${http}: a token about to run out is renewed before it does`, sent(tok).length === 2 && handed(http) === 2, `${sent(tok).length}`);
    reset();
    env = fresh();
    await send(env);
    const changed = http === 'microsoft'
      ? [{ MSMAIL_CLIENT_SECRET: 'another-made-up-secret' }, { MSMAIL_TENANT_ID: '22222222-2222-3333-4444-555555555555' }, { MSMAIL_MAILBOX: 'other@example.org' }, { MSMAIL_CLIENT_ID: '77777777-7777-8888-9999-000000000000' }]
      : [{ GMAIL_MAILBOX: 'other@example.org' }, { GMAIL_SERVICE_ACCOUNT_JSON: keyFile(generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey) }];
    for (const change of changed) await send({ ...env, ...change });
    check(`${http}: changed settings never reuse a token`, sent(tok).length === 1 + changed.length && new Set(sent(api).map((x) => x.headers.authorization)).size === 1 + changed.length, `${sent(tok).length}`);
    reset();
    env = fresh();
    await send(env);
    mode[api] = 'once:unauthorized';
    r = await send(env);
    check(`${http} 401: a new token and one more try`, r.sent && !r.backup && handed(http) === 3 && sent(tok).length === 2 && handed('resend') === 0 && sent(api)[1].headers.authorization !== sent(api)[2].headers.authorization, `${handed(http)} ${sent(tok).length}`);
    reset(); mode[api] = 'unauthorized';
    r = await send(fresh());
    check(`${http} 401 twice: refused, then the backup`, r.sent && r.backup && handed(http) === 2 && handed('resend') === 1, `${handed(http)}`);
    reset();
    env = fresh();
    await send(env);
    mode[api] = 'once:unauthorized'; mode[tok] = 'refuse';
    r = await send(env);
    check(`${http} 401 and no new token: refused, then the backup`, r.sent && r.backup && handed(http) === 2 && handed('resend') === 1);
  }

  // ---------- SMTP, every point it can fail ----------
  const before = ['greeting', 'ehlo', 'starttls', 'ehlo2', 'auth', 'mail', 'rcpt', 'data'];
  use('smtp', 'resend');
  for (const at of before) {
    for (const how of at === 'greeting' ? ['554', '421', 'drop', 'end', 'garbage'] : ['451', '550', 'drop']) {
      reset({ at, how });
      r = await send();
      check(`SMTP ${at} ${how}: refused, the backup sends it once`, r.sent && r.backup && mail.delivered.length === 0 && handed('resend') === 1 && clean(), `${mail.delivered.length},${handed('resend')} ${r.reason}`);
    }
  }
  for (const [at, how] of [['login', '535'], ['password', 'drop'], ['auth', '535']]) {
    reset({ at, how, auth: 'LOGIN' });
    r = await send();
    check(`SMTP LOGIN ${at} ${how}: refused`, r.sent && r.backup && mail.delivered.length === 0 && handed('resend') === 1, r.reason);
  }
  for (const how of ['drop', 'early']) {
    reset({ at: 'body', how });
    r = await send({ ...ENV }, { html: `<p>${'long words '.repeat(400000)}</p>` });
    check(`SMTP ${how === 'drop' ? 'connection lost' : 'gives up'} while the message is being written: refused`, r.sent && r.backup && mail.delivered.length === 0 && handed('resend') === 1, `${r.sent} ${r.reason}`);
  }
  for (const how of ['451', '554']) {
    reset({ at: 'dot', how });
    r = await send();
    check(`SMTP ${how} to the whole message: refused, so the backup sends it`, r.sent && r.backup && mail.delivered.length === 1 && handed('resend') === 1, `${mail.delivered.length},${handed('resend')}`);
  }
  for (const how of ['drop', 'end', 'garbage', '354', 'hang']) {
    reset({ at: 'dot', how });
    r = await send();
    check(`SMTP ${how} after the final dot: unknown, never sent again`, !r.sent && mail.delivered.length === 1 && mail.sessions === 1 && handed('resend') === 0 && rows()[0].result === 'unknown', `${mail.delivered.length},${handed('resend')} ${rows()[0]?.result}`);
  }
  for (const how of ['drop', 'hang', '500']) {
    reset({ at: 'quit', how });
    r = await send();
    check(`SMTP QUIT ${how} changes nothing`, r.sent && !r.backup && mail.delivered.length === 1 && handed('resend') === 0 && r.ms < 3000, `${r.ms} ${r.reason}`);
  }
  for (const at of ['greeting', 'mail']) {
    reset({ at, how: 'hang' });
    r = await send();
    check(`SMTP ${at} never answers: refused when the time is up, nothing sent`, !r.sent && mail.delivered.length === 0 && handed('resend') === 0 && r.ms >= 7500 && r.ms < 9500 && rows()[0].result === 'refused', `${r.ms} ${rows()[0]?.result}`);
  }
  reset({ starttls: false });
  r = await send();
  check('no STARTTLS on offer: nothing but the greeting is said in plain text', r.sent && r.backup && mail.commands.every((c) => c.line.startsWith('EHLO')) && mail.delivered.length === 0, mail.commands.map((c) => c.line).join());
  reset({ how: 'inject' });
  r = await send();
  check('text slipped in before TLS is refused', r.sent && r.backup && mail.delivered.length === 0 && !mail.commands.some((c) => /AUTH|MAIL/.test(c.line)), r.reason);
  for (const cert of ['otherName', 'untrusted']) {
    for (const [tlsMode, port] of [['starttls', SMTP_PORT], ['tls', SMTPS_PORT]]) {
      reset({ cert });
      r = await send({ ...ENV, SMTP_TLS: tlsMode, SMTP_PORT: String(port) });
      check(`${tlsMode}, certificate ${cert}: refused before any sign-in`, r.sent && r.backup && mail.delivered.length === 0 && !mail.commands.some((c) => /AUTH/.test(c.line)), r.reason);
    }
  }
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  reset({ cert: 'untrusted' });
  r = await send();
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  check('...even with certificate checks switched off for Node', r.backup && mail.delivered.length === 0);
  reset();
  r = await send({ ...ENV, SMTP_TLS: 'tls' });
  check('TLS from the start against a plain server: refused', r.sent && r.backup && mail.delivered.length === 0);
  reset({ auth: '' });
  r = await send();
  check('no PLAIN or LOGIN: refused', r.backup && mail.delivered.length === 0);
  reset();
  r = await send({ ...ENV, SMTP_PORT: String(SMTP_PORT + 40) });
  check('nothing listening: refused', r.backup && mail.delivered.length === 0 && mail.sessions === 0);

  use('resend', 'smtp');
  reset(); mode.resend = 'refuse';
  r = await send();
  check('SMTP as backup accepts', r.sent && r.backup && mail.delivered.length === 1 && handed('resend') === 1);
  for (const [at, how, result] of [['mail', '550', 'refused'], ['dot', 'drop', 'unknown']]) {
    reset({ at, how }); mode.resend = 'refuse';
    r = await send();
    check(`SMTP as backup ${at} ${how}: ${result}, one try each`, !r.sent && handed('resend') === 1 && mail.sessions === 1 && rows()[0].result === result, rows()[0]?.result);
  }
  reset(); mode.resend = 'fail';
  r = await send();
  check('resend unknown: SMTP as backup is not used', !r.sent && mail.sessions === 0);
  use('smtp', 'microsoft');
  reset({ at: 'dot', how: 'drop' });
  await send(fresh());
  check('one mailbox service as the other’s backup: an unknown is not passed on', got.length === 0 && mail.delivered.length === 1);

  // ---------- blocked destinations ----------
  const message1 = M.buildMessage({ from: FROM, replyTo: 'r@example.org', to: 't@example.org', subject: 's', text: 't', html: 'h' });
  const cfg = { host: 'mail.test.example', port: SMTP_PORT, user: 'u', password: 'p-made-up', mode: 'starttls' };
  for (const list of [['127.0.0.1'], ['93.184.216.34', '10.0.0.1'], ['2606:4700::1111', '::ffff:127.0.0.1'], ['64:ff9b::7f00:1'], ['169.254.169.254'], []]) {
    smtpReset();
    let lookups = 0;
    const out = await Smtp.sendSmtp(message1, cfg, 3000, async () => (lookups++, list));
    check(`a name leading to ${list.join(' and ') || 'nothing'}: refused, no connection, one look-up`, out.result === 'refused' && out.reason.includes(list.length ? 'not allowed' : 'could not be found') && mail.sessions === 0 && lookups === 1, `${out.result} ${out.reason}`);
  }
  const L = { ...ENV, SMTP_TEST_ADDRESS: undefined };
  check('without the test setting a name is looked up and only the listed ports work', !Smtp.smtpConfig({ ...L, SMTP_PORT: '2524' }) && !!Smtp.smtpConfig({ ...L, SMTP_PORT: '587' }) && !Smtp.smtpConfig({ ...L, SMTP_PORT: '587' }).testAddress);
  for (const port of ['22', '80', '443', '26', '0', '70000', '25 ', '587\r\n']) check(`port ${JSON.stringify(port)} is not used`, !Smtp.smtpConfig({ ...L, SMTP_PORT: port }));
  check('the test address is loopback only', !Smtp.smtpConfig({ ...ENV, SMTP_PORT: '587', SMTP_TEST_ADDRESS: '10.0.0.1' }).testAddress);
  check('test settings are ignored in production without the flag', !Smtp.smtpConfig({ ...ENV, SMTP_PORT: '587', NODE_ENV: 'production' }).testAddress && !Smtp.smtpConfig({ ...ENV, SMTP_PORT: '587', NODE_ENV: 'production' }).testCa && !!Smtp.smtpConfig({ ...ENV, NODE_ENV: 'production', MAIL_TEST_ENDPOINTS: '1' }).testAddress);
  const O = await mods.vite.ssrLoadModule('/src/lib/mail/override.ts');
  const real = 'https://graph.microsoft.com/v1.0';
  check('...and so are the test addresses of the APIs', O.endpoint('MSMAIL_API_URL', real, { ...MS, NODE_ENV: 'production' }) === real && O.endpoint('MSMAIL_API_URL', real, { MSMAIL_API_URL: 'http://example.org/x' }) === null);
  check('a password from the server is not sent to a saved host', !Smtp.smtpConfig({ ...ENV, SMTP_HOST: undefined }));
  check('a host that is not a name is not used', !Smtp.smtpConfig({ ...ENV, SMTP_HOST: '127.0.0.1' }) && !Smtp.smtpConfig({ ...ENV, SMTP_HOST: 'x.example.org\r\nRCPT TO:<a@b.co>' }));
  reset();
  use('smtp');
  r = await send(ENV, { to: 'a@example.org>\r\nRCPT TO:<b@example.org' });
  check('an address with a line break reaches no server', !r.sent && mail.sessions === 0, r.reason);

  // ---------- sender ----------
  const noFrom = { ...ENV, EMAIL_FROM: undefined };
  reset();
  r = await send(noFrom);
  check('with no sender set anywhere, the mailbox is the sender', r.sent && read(mail.delivered[0].raw).headers.from === 'mailer@example.org', r.reason);
  set({ 'general.name': 'General Name' });
  reset();
  r = await send(noFrom);
  check('...with the name that is set', r.sent && /^General Name\r\n <mailer@example\.org>$/.test(read(mail.delivered[0].raw).headers.from), read(mail.delivered[0]?.raw ?? '\r\n\r\n').headers.from);
  set({ 'editorial.address': 'editors@example.org' });
  reset();
  r = await send(noFrom);
  check('...a sender address that is set is used as it is', r.sent && mail.commands.some((c) => c.line === 'MAIL FROM:<editors@example.org>'));
  set({ 'general.name': '', 'editorial.address': '' });
  use('resend');
  check('Resend still needs a sender of its own', (await send(noFrom)).reason === 'sender address is not configured');

  // ---------- nothing secret anywhere ----------
  const details = results.map((x) => x.detail).filter(Boolean).join(' | ');
  const tokens = Array.from({ length: tokenNumber }, (_, i) => `madeUpToken-${i + 1}-zZ9kLm2Xv8`);
  const secrets = [MS_SECRET, SMTP_PASSWORD, Buffer.from(SMTP_PASSWORD).toString('base64'), ...KEY_LINES, ...tokens];
  check('a service’s own words are cleaned of secrets, tokens, key lines and addresses', details.length > 0 && !secrets.some((s) => details.includes(s)) && !details.includes('victim-person'), details.slice(0, 300));
  const redacted = Sec.redactSecrets(`${tokens.at(-1)} ${KEY_LINES[3]} ${keyFile()} ${MS_SECRET} ${SMTP_PASSWORD}`, [], ENV);
  const odd = "ab!c~(d)*x y'z";
  check('...also as a form sends them', !Sec.redactSecrets(`form ${new URLSearchParams({ v: odd })}`, [odd], {}).includes('ab%21c'));
  check('redactSecrets covers the new secrets, the latest token and each line of the key', !secrets.some((s) => redacted.includes(s)), redacted);
  const stored = JSON.stringify(['email_settings', 'email_log', 'email_hour', 'audit_log', 'service_secrets', 'app_state'].map((t) => w.prepare(`SELECT * FROM ${t}`).all()));
  check('no secret, token, recipient or text in the database', !secrets.some((s) => stored.includes(s)) && !/reader-private|subject words|body words/.test(stored));
  check('nothing was logged with a secret, token, address or text', !secrets.some((s) => seen.join('\n').includes(s)) && !/example\.org|subject words|body words/.test(seen.join('\n')), seen.join(' | ').slice(0, 300));
  w.close();
}

// ================= (4) the screens on the built server =================
const PEOPLE = {};
const sha = (v) => createHash('sha256').update(v).digest('hex');
let db, server, logs = [];
const run = (sql, ...a) => db.prepare(sql).run(...a);
const q = (sql, ...a) => db.prepare(sql).all(...a);
function person(name, encrypt) {
  const now = Date.now();
  const id = Number(run('INSERT INTO users (email, name, role, access, status, created_at, updated_at, activated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', `${name}@example.org`, `Synthetic ${name}`, 'admin', 'full', 'active', now, now, now).lastInsertRowid);
  run('INSERT INTO totp_credentials (user_id, secret_enc, confirmed_at, created_at) VALUES (?, ?, 1, 1)', id, encrypt(SECRET_32));
  const t = randomBytes(32).toString('base64url');
  run('INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, mfa_passed, fresh_at) VALUES (?, ?, ?, ?, ?, 1, ?)', sha(t), id, now, now, now + 6 * 86400000, now);
  PEOPLE[name] = { id, token: t };
}
const data = path.join(scratch, 'data');
const KEY_VARS = ['RESEND_API_KEY', 'EMAIL_API_URL', 'EMAIL_FROM', 'EMAIL_REPLY_TO', 'MAIL_TEST_ENDPOINTS', 'NODE_ENV', ...[...Object.keys(MS), ...Object.keys(GO), ...Object.keys(SM)], 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY', 'SES_REGION'];
async function start(env = {}) {
  const clean = { ...process.env };
  for (const k of KEY_VARS) delete clean[k];
  delete clean.DATA_DIR;
  logs = [];
  server = spawn(process.execPath, ['dist/server/entry.mjs'], {
    cwd: ROOT,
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
async function req(method, url, fields) {
  const headers = { Cookie: `__Host-imc_session=${PEOPLE.admin.token}` };
  if (method !== 'GET') headers.Origin = BASE;
  let body;
  if (fields) { body = new URLSearchParams(fields); headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(BASE + url, { method, headers, body, redirect: 'manual' });
  const text = await res.text();
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith('__Host-imc_session='));
  if (cookie) PEOPLE.admin.token = cookie.slice(cookie.indexOf('=') + 1).split(';')[0];
  return { status: res.status, text, loc: res.headers.get('location') ?? '' };
}
const version = (service) => String(db.prepare('SELECT version v FROM service_secrets WHERE service = ?').get(service)?.v ?? 0);
const connect = (service, fields) => req('POST', '/admin/services', { action: 'save', service, version: version(service), page_user: String(PEOPLE.admin.id), ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [`field_${k}`, v])) });
const emailSave = (service) => req('POST', '/admin/services/email', { action: 'save', version: String(db.prepare('SELECT version v FROM email_settings').get()?.v ?? 0), page_user: String(PEOPLE.admin.id), service, backup: '', hourlyLimit: '' });
const testSend = () => req('POST', '/admin/services/email', { action: 'test', page_user: String(PEOPLE.admin.id) });
const sectionOf = (html, id) => new RegExp(`<section[^>]*id="svc-${id}"[\\s\\S]*?</section>`).exec(html)?.[0] ?? '';

async function screens(encrypt) {
  db = openDatabase(data);
  db.exec('PRAGMA busy_timeout = 5000');
  runMigrations(db, ALL_MIGRATIONS);
  run("INSERT INTO app_state (key, value, updated_at) VALUES ('git_adopted_at', '1', 1)");
  person('admin', encrypt);
  for (const k of Object.keys(mode)) mode[k] = 'ok';
  smtpReset();
  got.length = 0;
  const tests = { MSMAIL_TOKEN_URL: MS.MSMAIL_TOKEN_URL, MSMAIL_API_URL: MS.MSMAIL_API_URL, GMAIL_TOKEN_URL: GO.GMAIL_TOKEN_URL, GMAIL_API_URL: GO.GMAIL_API_URL, SMTP_TEST_ADDRESS: '127.0.0.1', SMTP_TEST_CA: CA_FILE };
  check('built server starts', await start(tests));

  let r = await req('GET', '/admin/services');
  check('Connections lists the three services', ['microsoft', 'google', 'smtp'].every((id) => sectionOf(r.text, id)), String(r.status));
  const smtpForm = sectionOf(r.text, 'smtp');
  check('...every field has a label, and port and security are lists', ['host', 'port', 'tls', 'user', 'password'].every((f) => smtpForm.includes(`for="svc-smtp-${f}"`) && smtpForm.includes(`id="svc-smtp-${f}"`)) && /<select[^>]*id="svc-smtp-port"/.test(smtpForm) && /<select[^>]*id="svc-smtp-tls"/.test(smtpForm) && smtpForm.includes('value="2587"') && !smtpForm.includes('value="80"'));

  r = await connect('google', { service_account_json: '{"client_email":"a@example.org","private_key":"not a key"}', mailbox: 'stories@example.org' });
  check('a key file without a usable key is refused, not echoed', r.status === 400 && r.text.includes('service account key file') && !r.text.includes('not a key') && version('google') === '0', String(r.status));
  r = await connect('google', { service_account_json: keyFile().replace(/\n/g, ''), mailbox: 'stories@example.org' });
  check('a pasted key file is saved', r.status === 303, `${r.status} ${r.text.match(/svc-error[^<]*>([^<]*)/)?.[1]}`);
  r = await connect('microsoft', { tenant_id: 'common', client_id: CLIENT, client_secret: MS_SECRET, mailbox: 'stories@example.org' });
  check('"common" is refused as a tenant', r.status === 400 && version('microsoft') === '0' && !r.text.includes(MS_SECRET), String(r.status));
  r = await connect('microsoft', { tenant_id: TENANT, client_id: CLIENT, client_secret: MS_SECRET, mailbox: 'stories@example.org' });
  check('Microsoft is saved', r.status === 303, String(r.status));
  const smtpFields = { host: 'mail.test.example', port: '2525', tls: 'starttls', user: 'mailer@example.org', password: SMTP_PASSWORD };
  for (const [field, value] of [['host', '127.0.0.1'], ['host', 'localhost'], ['port', '80'], ['tls', 'none']]) {
    r = await connect('smtp', { ...smtpFields, [field]: value });
    check(`SMTP ${field} ${value} is refused`, r.status === 400 && version('smtp') === '0' && !r.text.includes(SMTP_PASSWORD), String(r.status));
  }
  // The mock listens on the test's own port; the form only offers the listed ones.
  r = await connect('smtp', smtpFields);
  check('SMTP is saved', r.status === 303, String(r.status));
  r = await connect('smtp', { ...smtpFields, host: 'mail.elsewhere.example', password: '' });
  check('a new server name needs the password again', r.status === 400 && r.text.includes('Enter the password again') && version('smtp') === '1', String(r.status));
  r = await connect('smtp', { ...smtpFields, port: '587', password: '' });
  check('...another change does not', r.status === 303 && version('smtp') === '2', String(r.status));
  r = await req('GET', '/admin/services');
  const boxes = JSON.stringify(q('SELECT * FROM service_secrets'));
  check('saved secrets are on no page and not readable in the database', [MS_SECRET, SMTP_PASSWORD, KEY_LINES[1], KEY_LINES[5]].every((s) => !r.text.includes(s) && !boxes.includes(s)) && r.text.includes('mail.test.example'));
  check('...and the saved choices are shown', /<option value="587" selected/.test(r.text) && /<option value="starttls" selected/.test(r.text));

  r = await req('GET', '/admin/services/email');
  check('Email settings offers all five services', ['resend', 'ses', 'microsoft', 'google', 'smtp'].every((id) => r.text.includes(`<option value="${id}"`)));
  check('...with set-up steps naming the smallest permissions', ['Application Mail.Send', 'New-ManagementRoleAssignment', 'application access policy', 'https://www.googleapis.com/auth/gmail.send', 'any</em> person in your domain', 'STARTTLS', 'app password', 'do not add a second'].every((w) => r.text.includes(w)), ['Application Mail.Send', 'New-ManagementRoleAssignment', 'application access policy', 'https://www.googleapis.com/auth/gmail.send', 'STARTTLS', 'app password', 'do not add a second'].filter((w) => !r.text.includes(w)).join());

  for (const [service, count] of [['microsoft', () => sent('graph').length], ['google', () => sent('gmail').length]]) {
    r = await emailSave(service);
    check(`${service} is chosen`, r.status === 303, String(r.status));
    got.length = 0;
    r = await testSend();
    check(`the test message goes through ${service}`, r.status === 303 && count() === 1, `${r.status} ${r.text.match(/mail-error[^<]*>([^<]*)/)?.[1]}`);
  }
  r = await req('GET', '/admin/services/email');
  check('with no sender set, the mailbox is used and no kind is named as missing one', !r.text.includes('id="mail-no-sender"'));
  mode.gmail = 'refuse';
  r = await testSend();
  check('a refusal is said with the service’s words, cleaned', r.status === 502 && r.text.includes('answered 403') && r.text.includes('[redacted]') && !KEY_LINES.some((l) => r.text.includes(l)) && !/madeUpToken|victim-person/.test(r.text) && !r.text.includes(MS_SECRET), String(r.status));
  mode.gmail = 'ok';

  // SMTP: the saved port is not where the mock is, so the server's own setting is used for it.
  await stop();
  check('the server starts with the port set', await start({ ...tests, SMTP_PORT: String(SMTP_PORT) }));
  r = await emailSave('smtp');
  check('SMTP is chosen', r.status === 303, String(r.status));
  r = await testSend();
  check('the test message goes through SMTP', r.status === 303 && mail.delivered.length === 1 && mail.delivered[0].secure && read(mail.delivered[0].raw).headers.to === 'admin@example.org', `${r.status} ${r.text.match(/mail-error[^<]*>([^<]*)/)?.[1]}`);
  smtpReset({ at: 'auth', how: '535' });
  r = await testSend();
  check('...a refused sign-in is said without the password', r.status === 502 && r.text.includes('535') && !r.text.includes(SMTP_PASSWORD) && !r.text.includes(Buffer.from(SMTP_PASSWORD).toString('base64')) && !r.text.includes('victim-person'), String(r.status));
  const all = logs.join('');
  check('server logs hold no secret, token or address', ![MS_SECRET, SMTP_PASSWORD, ...KEY_LINES].some((s) => all.includes(s)) && !/madeUpToken|@example\.org/.test(all), all.slice(0, 300));
  check('audit entries name fields only', q("SELECT detail FROM audit_log WHERE action LIKE 'service.%' OR action LIKE 'email.%'").every((a) => !/@|mail\.test|madeUp/.test(a.detail)));
  await stop();

  smtpReset();
  check('in production the test settings are ignored', await start({ ...tests, SMTP_PORT: String(SMTP_PORT), NODE_ENV: 'production' }));
  check('...with a warning when the server starts', await until(() => /\[mail\] WARNING: MSMAIL_TOKEN_URL.*ignored/.test(logs.join('')), 3000), logs.join('').slice(0, 300));
  r = await testSend();
  check('...so the made-up server name is looked up, not the mock', r.status === 502 && mail.sessions === 0, `${r.status} ${mail.sessions}`);
  await stop();
  check('with the flag, the start says so', (await start({ ...tests, NODE_ENV: 'production', MAIL_TEST_ENDPOINTS: '1' })) && (await until(() => /\[mail\] WARNING: .*MAIL_TEST_ENDPOINTS=1/.test(logs.join('')), 3000)));
  await stop();
  db.close();
}

let vite;
try {
  vite = await createServer({ configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  await startHttp();
  await startSmtp();

  const dir = path.join(scratch, 'unit');
  const d = openDatabase(dir);
  runMigrations(d, ALL_MIGRATIONS);
  d.prepare("INSERT INTO app_state (key, value, updated_at) VALUES ('git_adopted_at', '1', 1)").run();
  d.prepare("INSERT INTO users (id, email, name, role, access, status, created_at, updated_at) VALUES (7, 'u@example.org', 'Synthetic Unit', 'admin', 'full', 'active', 1, 1)").run();
  d.close();
  process.env.DATA_DIR = dir;
  process.env.AUTH_SECRET = AUTH_SECRET;
  const load = (p) => vite.ssrLoadModule(`/src/lib/${p}.ts`);
  // email.ts first: it sits in a circle of imports with the database.
  const mods = { vite, E: await load('email'), S: await load('mail/settings'), Sec: await load('service-secrets'), M: await load('mail/mime'), Smtp: await load('mail/smtp'), N: await load('mail/net-guard') };

  section('message');
  mimeChecks(mods.M, mods.Smtp);
  section('addresses');
  addresses(mods.N);
  section('sending');
  const keep = (level) => { const real = console[level]; console[level] = (...a) => (String(a[0]).startsWith('FAIL') || String(a[0]).startsWith('--') ? real(...a) : seen.push(a.join(' '))); return () => (console[level] = real); };
  const restore = [keep('log'), keep('warn'), keep('error')];
  try {
    await sending(mods);
  } finally {
    restore.forEach((f) => f());
  }
  section('screens');
  const { encryptSecret } = await load('auth/secret');
  await screens(encryptSecret);
} catch (err) {
  fails++;
  console.log('FAIL  crashed:', err);
} finally {
  await stop();
  httpMock?.closeAllConnections();
  httpMock?.close();
  for (const s of open) s.destroy();
  smtpServer?.close();
  smtpsServer?.close();
  await vite?.close();
  fs.rmSync(scratch, { recursive: true, force: true });
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
