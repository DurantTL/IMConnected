// Any SMTP server (issue #287), with node:net and node:tls only. TLS is required: from the start (usually port 465) or by
// STARTTLS (usually 587), never carrying on in plain text, and the certificate is always checked. The password is only
// ever sent inside TLS.
//
// What became of a message: until the closing dot of DATA is written the server can't have it, so every failure is
// `refused`. From that moment only a 2xx is accepted, a 4xx or 5xx is refused, and anything else is `unknown`: it is
// never sent again. QUIT changes nothing.
import { readFileSync } from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import { withDeadline } from '../db/deadline.mjs';
import { rememberSecret, serviceValue, SMTP_PORTS } from '../service-secrets';
import { asciiAddress, buildMessage, domainOf, type Message } from './mime';
import { HOST_NAME, lookupAll, publicAddress, type Lookup } from './net-guard';
import { testSetting } from './override';
import type { Adapter, Env, Outcome, Outgoing } from './types';

const REPLY_MAX = 16 * 1024;
const LINE_MAX = 998;

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  mode: 'starttls' | 'tls';
  /** Tests only: connect here instead of looking the name up, and trust this certificate authority. */
  testAddress?: string;
  testCa?: string;
}

export function smtpConfig(env: Env): SmtpConfig | null {
  // A password the server set is never sent to a host someone saved in the dashboard.
  if (env.SMTP_PASSWORD && !env.SMTP_HOST) return null;
  const host = serviceValue('smtp', 'host', env);
  const port = serviceValue('smtp', 'port', env);
  const user = serviceValue('smtp', 'user', env);
  const password = serviceValue('smtp', 'password', env);
  const mode = serviceValue('smtp', 'tls', env);
  const address = testSetting('SMTP_TEST_ADDRESS', env);
  const testAddress = address === '127.0.0.1' || address === '::1' ? address : undefined;
  if (!host || !HOST_NAME.test(host) || !port || !user || !password || (mode !== 'starttls' && mode !== 'tls')) return null;
  if (!/^\d{1,5}$/.test(port) || !(testAddress ? Number(port) >= 25 && Number(port) < 65536 : (SMTP_PORTS as readonly string[]).includes(port))) return null;
  return { host, port: Number(port), user, password, mode, testAddress, testCa: testSetting('SMTP_TEST_CA', env) };
}

class SmtpError extends Error {
  constructor(public reason: string, public status?: number, public detail?: string) {
    super(reason);
  }
}

interface Reply { code: number; text: string; lines: string[] }

/** Reads one socket's replies, one at a time. */
class Replies {
  private buffer = '';
  private ended = false;
  private wake: (() => void) | undefined;
  private onData = (chunk: Buffer) => {
    this.buffer += chunk.toString('latin1');
    if (this.buffer.length > REPLY_MAX) this.socket.destroy();
    this.wake?.();
  };
  private onEnd = () => {
    this.ended = true;
    this.wake?.();
  };

  constructor(private socket: net.Socket) {
    socket.on('data', this.onData);
    socket.on('end', this.onEnd);
    socket.on('close', this.onEnd);
    socket.on('error', this.onEnd);
  }

  /** Has the server said something nobody asked for? */
  get unread(): boolean {
    return this.buffer.length > 0;
  }

  get closed(): boolean {
    return this.ended;
  }

  /** Stop reading, for TLS to take the socket over. */
  release(): void {
    this.socket.off('data', this.onData);
    this.socket.pause();
  }

  async next(): Promise<Reply> {
    for (;;) {
      const reply = this.take();
      if (reply) return reply;
      if (this.ended || this.socket.destroyed) throw new SmtpError('the connection to the mail server was lost');
      await new Promise<void>((resolve) => { this.wake = resolve; });
      this.wake = undefined;
    }
  }

  private take(): Reply | null {
    const lines: string[] = [];
    let at = 0;
    for (;;) {
      const end = this.buffer.indexOf('\r\n', at);
      if (end < 0) return null;
      const line = this.buffer.slice(at, end);
      at = end + 2;
      const m = /^([2-5]\d\d)(?:([ -])(.*))?$/.exec(line);
      if (!m) throw new SmtpError('the mail server gave an answer that could not be read');
      lines.push(m[3] ?? '');
      if (m[2] !== '-') {
        this.buffer = this.buffer.slice(at);
        return { code: Number(m[1]), lines, text: Buffer.from(`${m[1]} ${lines.join(' ')}`, 'latin1').toString('utf8').slice(0, 1000) };
      }
    }
  }
}

/** Lines end CRLF and a line that starts with a dot gets one more. */
export function dotStuff(raw: string): string {
  const body = raw.replace(/\r\n|\r|\n/g, '\r\n').replace(/^\./gm, '..');
  return body.endsWith('\r\n') ? body : `${body}\r\n`;
}

const connected = (socket: net.Socket, event: 'connect' | 'secureConnect', ms: number) =>
  new Promise<void>((resolve, reject) => {
    const done = (err?: Error) => {
      clearTimeout(timer);
      socket.off(event, ok);
      socket.off('error', done);
      socket.off('close', closed);
      if (err) reject(err);
      else resolve();
    };
    const ok = () => done();
    const closed = () => done(new Error('closed'));
    const timer = setTimeout(() => done(new Error('slow')), ms);
    socket.once(event, ok);
    socket.once('error', done);
    socket.once('close', closed);
  });

const CONNECT_MS = 4000;

/** One message in one session, at most `ms` in all. Never throws. `lookup` is for tests. */
export async function sendSmtp(message: Message, cfg: SmtpConfig, ms: number, lookup: Lookup = lookupAll): Promise<Outcome> {
  const end = Date.now() + ms;
  const sockets: net.Socket[] = [];
  let committed = false;
  let accepted = false;

  const session = async (signal: AbortSignal): Promise<Outcome> => {
    const alive = () => {
      if (signal.aborted) throw new SmtpError('the mail server timed out');
    };
    let addresses: string[];
    if (cfg.testAddress) addresses = [cfg.testAddress];
    else {
      addresses = await lookup(cfg.host).catch(() => []);
      if (!addresses.length) throw new SmtpError('the mail server’s name could not be found');
      if (!addresses.every(publicAddress)) throw new SmtpError('the mail server’s name leads to an address that is not allowed');
    }
    alive();

    // Nothing can have been sent before there is a connection, so stop in time for the backup service to be tried (many
    // hosting companies silently drop mail ports).
    const reachBy = Math.min(end, Date.now() + CONNECT_MS);
    let raw: net.Socket | undefined;
    for (const [i, address] of addresses.entries()) {
      const socket = net.connect({ host: address, port: cfg.port });
      sockets.push(socket);
      socket.on('error', () => {});
      const left = Math.max(1, reachBy - Date.now());
      try {
        await connected(socket, 'connect', left / (addresses.length - i));
        raw = socket;
        break;
      } catch {
        socket.destroy();
        alive();
      }
    }
    if (!raw) throw new SmtpError('the mail server could not be reached');

    const secure = async (plain: net.Socket): Promise<net.Socket> => {
      const socket = tls.connect({
        socket: plain,
        servername: cfg.host,
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
        ...(cfg.testCa ? { ca: [...tls.rootCertificates, readFileSync(cfg.testCa, 'utf8')] } : {}),
      });
      sockets.push(socket);
      socket.on('error', () => {});
      try {
        await connected(socket, 'secureConnect', Math.max(1, end - Date.now()));
      } catch {
        throw new SmtpError('a secure connection to the mail server could not be made (check the port, the security setting and its certificate)');
      }
      alive();
      return socket;
    };

    let socket = cfg.mode === 'tls' ? await secure(raw) : raw;
    let replies = new Replies(socket);
    const expect = async (codes: number[], what: string): Promise<Reply> => {
      const reply = await replies.next();
      alive();
      if (!codes.includes(reply.code)) throw new SmtpError(`the mail server ${what} (${reply.code})`, reply.code, reply.text);
      return reply;
    };
    const command = (line: string, codes: number[], what: string) => {
      alive();
      // Nothing the server says before it is asked belongs to this command.
      if (replies.unread) throw new SmtpError('the mail server sent something it was not asked for');
      socket.write(`${line}\r\n`);
      return expect(codes, what);
    };

    await expect([220], 'did not greet us');
    const name = domainOf(message.from.address);
    let hello = await command(`EHLO ${name}`, [250], 'did not accept the greeting');
    const offers = (word: string) => hello.lines.slice(1).map((l) => l.toUpperCase().split(/[ =]+/)).find((w) => w[0] === word);
    if (cfg.mode === 'starttls') {
      if (!offers('STARTTLS')) throw new SmtpError('the mail server does not offer STARTTLS, and nothing is sent without it');
      await command('STARTTLS', [220], 'did not start TLS');
      // Anything already behind the answer was not protected by TLS and could have been slipped in.
      if (replies.unread) throw new SmtpError('the mail server sent extra text before TLS started');
      replies.release();
      socket = await secure(socket);
      replies = new Replies(socket);
      hello = await command(`EHLO ${name}`, [250], 'did not accept the greeting');
    }

    const b64 = (v: string) => {
      const out = Buffer.from(v).toString('base64');
      rememberSecret(out);
      return out;
    };
    const auth = offers('AUTH') ?? [];
    if (auth.includes('PLAIN')) await command(`AUTH PLAIN ${b64(`\0${cfg.user}\0${cfg.password}`)}`, [235], 'did not accept the sign-in');
    else if (auth.includes('LOGIN')) {
      await command('AUTH LOGIN', [334], 'did not start the sign-in');
      await command(b64(cfg.user), [334], 'did not accept the sign-in');
      await command(b64(cfg.password), [235], 'did not accept the sign-in');
    } else throw new SmtpError('the mail server offers no sign-in this site can use (PLAIN or LOGIN)');

    await command(`MAIL FROM:<${message.from.address}>`, [250], 'did not accept the sender');
    await command(`RCPT TO:<${message.to.address}>`, [250, 251], 'did not accept the recipient');
    await command('DATA', [354], 'did not take the message');
    if (replies.unread) throw new SmtpError('the mail server sent something it was not asked for');
    await new Promise<void>((resolve) => socket.write(dotStuff(message.raw), () => resolve()));
    alive();
    // An answer before the closing dot means the server has given up on the message.
    if (replies.unread) await expect([], 'stopped taking the message');
    if (replies.closed || socket.destroyed || !socket.writable) throw new SmtpError('the connection to the mail server was lost');
    committed = true;
    socket.write('.\r\n');
    const answer = await replies.next();
    if (answer.code >= 200 && answer.code < 300) {
      accepted = true;
      try {
        socket.end('QUIT\r\n');
      } catch {
        /* the message is already accepted */
      }
      return { result: 'accepted', status: answer.code };
    }
    const reason = `the mail server answered ${answer.code}`;
    return { result: answer.code >= 400 ? 'refused' : 'unknown', reason, status: answer.code, detail: answer.text };
  };

  try {
    if (message.raw.split('\r\n').some((line) => line.length > LINE_MAX)) return { result: 'refused', reason: 'the message has a line that is too long' };
    return await withDeadline(ms, (signal) => {
      signal.addEventListener('abort', () => sockets.forEach((s) => s.destroy()), { once: true });
      return session(signal);
    });
  } catch (err) {
    const e = err instanceof SmtpError ? err : undefined;
    const reason = err instanceof Error && err.name === 'TimeoutError' ? 'the mail server timed out' : (e?.reason ?? 'the mail server could not be reached');
    return { result: committed ? 'unknown' : 'refused', reason, status: e?.status, detail: e?.detail };
  } finally {
    // After an accepted message the socket is left a moment to send QUIT.
    if (accepted) setTimeout(() => sockets.forEach((s) => s.destroy()), 1000).unref();
    else sockets.forEach((s) => s.destroy());
  }
}

export const smtp: Adapter = {
  id: 'smtp',
  label: 'SMTP server',
  ready: (env) => !!smtpConfig(env),
  mailbox: (env) => {
    const user = smtpConfig(env)?.user;
    return user ? (asciiAddress(user) ?? undefined) : undefined;
  },
  async send(msg: Outgoing, env, ms) {
    const cfg = smtpConfig(env);
    if (!cfg) return { result: 'refused', reason: 'the SMTP server is not set up' };
    const message = buildMessage(msg);
    return message ? sendSmtp(message, cfg, ms) : { result: 'refused', reason: 'an email address could not be used' };
  },
};
