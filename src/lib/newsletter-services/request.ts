// The one way a newsletter service is asked anything (issue #276): a fixed address, a list of the paths each adapter may
// use, no redirects, a time limit that covers the whole answer, a size limit, and one retry after "too many requests".
import { answerText, withDeadline } from '../db/deadline.mjs';
import { redactSecrets } from '../service-secrets';
import { ServiceProblem, type RequestSpec } from './types';

const ANSWER_MAX = 2 * 1024 * 1024;
export const REQUEST_MS = 20_000;
const TLS_CODES = new Set(['CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_TLS_CERT_ALTNAME_INVALID']);

/** Did the request fail while connecting, so that nothing can have arrived? */
function neverSent(err: unknown): boolean {
  const cause = (err as { cause?: { code?: string; syscall?: string; errors?: unknown[] } })?.cause;
  const one = (e: unknown) => {
    const c = e as { code?: string; syscall?: string };
    return c?.syscall === 'connect' || c?.syscall === 'getaddrinfo' || c?.code === 'UND_ERR_CONNECT_TIMEOUT' || TLS_CODES.has(c?.code ?? '');
  };
  if (!cause) return false;
  return Array.isArray(cause.errors) && cause.errors.length ? cause.errors.every(one) : one(cause);
}

/** What the service said, from the shapes the five of them use. */
export function problemWords(text: string): string {
  try {
    const o = JSON.parse(text) as any;
    const first = Array.isArray(o) ? o[0] : o;
    const parts = [first?.title, first?.detail, first?.message, first?.error_message, first?.error_description, typeof first?.error === 'string' ? first.error : undefined,
      ...(Array.isArray(first?.errors) ? first.errors.map((e: any) => (typeof e === 'string' ? e : [e?.field, e?.message].filter(Boolean).join(': '))) : [])];
    return redactSecrets([...new Set(parts.filter((p): p is string => typeof p === 'string' && !!p))].join('. ')).slice(0, 300);
  } catch {
    return '';
  }
}

export interface Target {
  label: string;
  base: string;
  headers: Record<string, string>;
  allow: readonly RegExp[];
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** How long to wait after "too many requests": what the service says, 5 seconds at most. */
const afterBusy = (header: string | null) => {
  const s = Number(header);
  return Math.min(5000, Number.isFinite(s) && s > 0 ? s * 1000 : 1000);
};

export async function ask(target: Target, spec: RequestSpec, ms = REQUEST_MS): Promise<any> {
  const line = `${spec.method} ${spec.path}`;
  if (!target.allow.some((a) => a.test(line))) throw new ServiceProblem('refused', 'This request is not allowed.');
  const url = new URL(target.base + spec.path);
  for (const [k, v] of Object.entries(spec.query ?? {})) url.searchParams.set(k, String(v));
  const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': 'IMConnected', ...target.headers };
  if (spec.body !== undefined) headers['Content-Type'] = 'application/json';
  const body = spec.body === undefined ? undefined : JSON.stringify(spec.body);

  for (let again = false; ; again = true) {
    let res: Response | undefined;
    let text: string | null = '';
    try {
      await withDeadline(ms, async (signal) => {
        res = await fetch(url, { method: spec.method, headers, body, signal, redirect: 'manual' });
        text = await answerText(res, signal, ANSWER_MAX);
      });
    } catch (err) {
      const certain = !res && neverSent(err);
      throw new ServiceProblem(certain ? 'refused' : 'unknown', certain ? `${target.label} could not be reached.` : `${target.label} did not answer in time, or the connection broke.`);
    }
    const status = res!.status;
    const said = () => { const w = problemWords(text ?? ''); return w ? ` ${target.label} says: ${w}` : ''; };
    if (status >= 200 && status < 300) {
      if (text === null) throw new ServiceProblem('unknown', `${target.label} sent an answer that is too large.`);
      if (!text.trim()) return {};
      try { return JSON.parse(text); } catch { throw new ServiceProblem('unknown', `${target.label} sent an answer that could not be read.`); }
    }
    if (status === 429) {
      if (!again) { await wait(afterBusy(res!.headers.get('retry-after'))); continue; }
      throw new ServiceProblem('refused', `${target.label} is busy (too many requests). Try again in a few minutes.`);
    }
    if (status === 401 || status === 403) throw new ServiceProblem('auth', `${target.label} did not accept the key.${said()}`);
    if (status === 404) throw new ServiceProblem('gone', `${target.label} could not find that.${said()}`);
    // 408, 409 and 499 can follow work already done; so can a redirect or a server's own failure.
    if (status >= 400 && status < 500 && status !== 408 && status !== 409 && status !== 499) throw new ServiceProblem('refused', `${target.label} did not accept it (${status}).${said()}`, status);
    throw new ServiceProblem('unknown', `${target.label} answered ${status}.`);
  }
}

/** The draft an update is about to replace must be the one made here: an id alone may be another account's. */
export function mustBeOurs(name: unknown, ref: string, label: string): void {
  if (!ref || !nameOf(name).includes(ref)) throw new ServiceProblem('gone', `The draft there is not the one made here: its name in ${label} does not hold ${ref}.`);
}

/** Only for tests: a service's address can be replaced outside production (or with NEWSLETTER_TEST_ENDPOINTS=1). */
export function testAddress(name: string, real: string, env: Record<string, string | undefined> = process.env): string | null {
  const override = env.NODE_ENV !== 'production' || env.NEWSLETTER_TEST_ENDPOINTS === '1' ? env[name]?.trim() : '';
  if (!override) return real;
  try {
    const u = new URL(override);
    return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) ? u.href.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}

/** A list from an answer: only objects, never anything else. */
export const rows = (value: unknown): Record<string, any>[] => (Array.isArray(value) ? value.filter((v) => !!v && typeof v === 'object') : []);
/** The first `n` characters, never half of one. */
export const cut = (text: string, n: number): string => [...text].slice(0, n).join('');
/** A name from a service, as one short line of text. */
export const nameOf = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' ? cut(String(value).toWellFormed().replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim(), 200) : '');
/** An id from a service that is safe to put in a path or a query. */
export const idOf = (value: unknown): string => (/^[A-Za-z0-9_-]{1,100}$/.test(String(value ?? '')) ? String(value) : '');
export function madeId(value: unknown, label: string): string {
  const id = idOf(value);
  if (!id) throw new ServiceProblem('unknown', `${label} did not say which draft it made.`);
  return id;
}
