// Access tokens for Microsoft 365 and Google (issue #287): kept in memory only, never stored or logged. One entry per
// exact set of settings, so a changed key, tenant or mailbox never reuses an old token; concurrent sends share one
// request. Also the one rule for a send that uses a token: a 401 means the message was not taken, so the token is renewed
// and it is tried once more, inside the same time.
import { createHash } from 'node:crypto';
import { answerText, withDeadline } from '../db/deadline.mjs';
import { rememberSecret } from '../service-secrets';
import { postOnce } from './http';
import type { Outcome } from './types';

const FETCH_MS = 8000;
const EARLY_MS = 5 * 60 * 1000;
/** With less than this left the message is not started: a request cut off at once could still arrive. */
const SEND_MIN_MS = 500;
const KEEP = 8;

type Failure = Extract<Outcome, { result: 'refused' }>;
type Got = { token: string } | { failure: Failure };
interface Entry { token?: string; renewAt?: number; pending?: Promise<Got> }

const cache = new Map<string, Entry>();

export interface TokenRequest {
  /** Everything a token depends on. */
  key: readonly string[];
  url: string;
  /** Built when a token is really asked for. Throwing means the key can't be used. */
  body: () => URLSearchParams;
}

const failed = (reason: string, status?: number, detail?: string): { failure: Failure } => ({ failure: { result: 'refused', reason, status, detail } });

async function fetchToken(req: TokenRequest): Promise<Got> {
  let status: number | undefined;
  try {
    const body = req.body();
    let text = '';
    let ok = false;
    await withDeadline(FETCH_MS, async (signal) => {
      const res = await fetch(req.url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(), signal, redirect: 'manual' });
      status = res.status;
      ok = res.ok;
      text = (await answerText(res, signal, 64 * 1024)) ?? '';
    });
    let answer: { access_token?: unknown; expires_in?: unknown; error?: unknown; error_description?: unknown } = {};
    try {
      answer = JSON.parse(text) ?? {};
    } catch {
      /* said by the status */
    }
    if (!ok) {
      const why = typeof answer.error_description === 'string' ? answer.error_description : typeof answer.error === 'string' ? answer.error : undefined;
      return failed(`signing in to the email service was refused (${status})`, status, why?.slice(0, 1000));
    }
    const token = answer.access_token;
    if (typeof token !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(token)) return failed('signing in to the email service gave no usable answer', status);
    rememberSecret(token);
    const lifeMs = (Number(answer.expires_in) > 0 ? Math.min(Number(answer.expires_in), 3600) : 600) * 1000;
    entry(req).token = token;
    entry(req).renewAt = Date.now() + lifeMs - Math.min(EARLY_MS, lifeMs / 2);
    return { token };
  } catch {
    return failed('signing in to the email service did not work', status);
  }
}

const id = (req: TokenRequest) => createHash('sha256').update(JSON.stringify(req.key)).digest('hex');

function entry(req: TokenRequest): Entry {
  const k = id(req);
  let e = cache.get(k);
  if (!e) {
    if (cache.size >= KEEP) cache.delete(cache.keys().next().value!);
    cache.set(k, (e = {}));
  }
  return e;
}

const TOKEN_WAIT_MS = 4000;

/** A token that is good now, waiting at most `ms`. */
async function token(req: TokenRequest, ms: number): Promise<Got> {
  const e = entry(req);
  if (e.token && Date.now() < e.renewAt!) return { token: e.token };
  e.pending ??= fetchToken(req).finally(() => { e.pending = undefined; });
  const pending = e.pending;
  try {
    // Nothing has been sent yet, so give up while there is still time for the backup service.
    return await withDeadline(Math.max(1, Math.min(ms, TOKEN_WAIT_MS)), () => pending);
  } catch {
    return failed('signing in to the email service timed out');
  }
}

/** One message to an API that takes a token, at most `ms` in all, the token included. Never throws. */
export async function sendWithToken(req: TokenRequest, url: string, body: string, ms: number): Promise<Outcome> {
  const end = Date.now() + ms;
  const post = async (): Promise<{ outcome: Outcome; used?: string }> => {
    const got = await token(req, end - Date.now());
    if ('failure' in got) return { outcome: got.failure };
    if (end - Date.now() < SEND_MIN_MS) return { outcome: { result: 'refused', reason: 'there was no time left to send' } };
    return { outcome: await postOnce(url, { Authorization: `Bearer ${got.token}`, 'Content-Type': 'application/json' }, body, end - Date.now()), used: got.token };
  };
  let done = await post();
  if (done.outcome.result === 'refused' && done.outcome.status === 401 && done.used) {
    const e = entry(req);
    // Another send may have renewed it already.
    if (e.token === done.used) e.token = undefined;
    done = await post();
  }
  // What an application may do is written into its token: keep a refused one and allowing it would seem to change nothing.
  if (done.outcome.result === 'refused' && done.outcome.status === 403 && done.used && entry(req).token === done.used) entry(req).token = undefined;
  return done.outcome;
}
