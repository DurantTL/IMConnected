// The one way Meta is asked anything (issue #284): a pinned Graph API version, appsecret_proof on every call made with a
// token, no redirects, a time limit that covers the whole answer, a size limit, and error words that are safe to show.
// Nothing here is retried. Documentation read on 2026-12-27: docs/SOCIAL-POSTING.md lists the pages.
import { createHmac } from 'node:crypto';
import { answerText, withDeadline } from '../db/deadline.mjs';
import { redactSecrets } from '../service-secrets';

/** To raise it: read Meta's changelog for every call below, change this line, run scripts/test-social-posting.mjs. */
export const GRAPH_VERSION = 'v27.0';
const ANSWER_MAX = 1024 * 1024;
export const REQUEST_MS = 30_000;

type Env = Record<string, string | undefined>;
/** Only for tests: a Meta address can be replaced outside production (or with META_TEST_ENDPOINTS=1). null = unusable. */
export function testAddress(name: string, real: string, env: Env = process.env): string | null {
  const override = env.NODE_ENV !== 'production' || env.META_TEST_ENDPOINTS === '1' ? env[name]?.trim() : '';
  if (!override) return real;
  try {
    const u = new URL(override);
    return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) ? u.href.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}
export const graphBase = (): string | null => testAddress('META_GRAPH_URL', 'https://graph.facebook.com');
export const dialogUrl = (): string | null => testAddress('META_DIALOG_URL', `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`);

/**
 * kind: 'refused' = Meta certainly did not do it; 'unknown' = it may have (no clear answer); the others are refusals with
 * a known cure: 'auth' (connect again), 'permission', 'busy' (rate limit).
 */
export type ProblemKind = 'refused' | 'unknown' | 'auth' | 'permission' | 'busy';
export class MetaProblem extends Error {
  /**
   * certain: this answer proves that nothing was made, also when it answers the request that publishes. `said`: Meta's own
   * words, cleaned.
   */
  constructor(readonly kind: ProblemKind, message: string, readonly code = 0, readonly subcode = 0, readonly certain = false, readonly said = '') {
    super(message);
    this.name = 'MetaProblem';
  }
}

/** Did the request fail while connecting, so that nothing can have arrived? */
function neverSent(err: unknown): boolean {
  const cause = (err as { cause?: { code?: string; syscall?: string; errors?: unknown[] } })?.cause;
  const one = (e: unknown) => {
    const c = e as { code?: string; syscall?: string };
    return c?.syscall === 'connect' || c?.syscall === 'getaddrinfo' || c?.code === 'UND_ERR_CONNECT_TIMEOUT';
  };
  if (!cause) return false;
  return Array.isArray(cause.errors) && cause.errors.length ? cause.errors.every(one) : one(cause);
}

const RATE = new Set([4, 9, 17, 32, 341, 613, 80001, 80002]);
/**
 * The only codes that prove a publishing request was turned away (Meta's error handling and Instagram error code pages):
 * sign-in, permission, limits, policy, repeats, and something wrong with what was sent. Any other answer to that request,
 * -1 ("Instagram server error"), 0, 1, 2, 24 ("temporary error publishing a container") and no code included, may hide a
 * post that went out, and so may 341, which Meta also uses for downtime. Add a code only when Meta's page says that it is a refusal.
 */
const CERTAIN = new Set([...[...RATE].filter((c) => c !== 341), 3, 10, 25, 100, 102, 190, 352, 368, 506, 9004, 9007, 36000, 36001, 36003, 36004]);
const isCertain = (status: number, code: number, subcode: number): boolean =>
  status >= 400 && status < 500 && status !== 408 && status !== 409 && subcode !== 2207001 && (CERTAIN.has(code) || (code >= 200 && code < 300));
/** What Meta's error codes mean, in our own words. The second part is what Meta said, cut and cleaned. */
export function explain(status: number, body: unknown, hide: readonly string[] = []): MetaProblem {
  const e = (body as { error?: Record<string, unknown> } | null)?.error;
  if (!e || typeof e !== 'object') {
    if (status === 429) return new MetaProblem('busy', 'Meta says too many requests. Try again later.');
    // No error from Meta itself: a proxy's page, an empty answer. It is not proof that nothing happened.
    return new MetaProblem('unknown', `Meta answered ${status} without saying why.`);
  }
  const code = Number(e.code) || 0, subcode = Number(e.error_subcode) || 0, certain = isCertain(status, code, subcode) && (e.is_transient !== true || RATE.has(code));
  let said = String(e.error_user_msg || e.message || '');
  for (const value of hide) if (value) said = said.split(value).join('[hidden]');
  said = redactSecrets(said).replace(/https?:\/\/\S+/g, '[address]').slice(0, 200);
  const with_ = (words: string) => (said ? `${words} Meta says: ${said}` : words);
  const make = (kind: ProblemKind, words: string) => new MetaProblem(kind, with_(words), code, subcode, certain, said);
  // Only a plain refusal ends the connection (and every time set with it), never a server error or a passing one.
  if ((code === 190 || code === 102) && status >= 400 && status < 500 && e.is_transient !== true) {
    const why = subcode === 460 ? ' The Facebook password was changed.' : subcode === 458 ? ' The app was removed from the Facebook account.'
      : subcode === 463 || subcode === 467 ? ' The sign-in expired or was withdrawn.' : subcode === 459 || subcode === 464 ? ' Facebook asks that person to sign in at facebook.com first.'
        : subcode === 492 ? ' That person no longer has a role on the Page.' : '';
    return make('auth', `Facebook ended the connection.${why} Connect again under Connected accounts.`);
  }
  if (RATE.has(code)) return make('busy', 'Meta’s limit on how often this can be done was reached. Wait, then try again.');
  if (code === 368) return make('refused', 'Meta has temporarily blocked this because of its policies.');
  if (code === 506) return make('refused', 'Meta says this was already posted. Look there first: if it is there, mark it as posted. Only if it is not, change the words and try again.');
  if (code === 10 || (code >= 200 && code < 300) || code === 3) return make('permission', 'The connection lacks a permission for this. Connect again and allow everything asked.');
  if (code === 9004) return make('refused', 'Instagram could not fetch a picture from your site.');
  // Codes under 3 are "something went wrong, maybe for a moment": they say nothing about whether it was done.
  if (e.is_transient === true || code < 3 || status >= 500 || status === 408 || status === 409 || status < 400) return make('unknown', 'Meta had a passing problem.');
  return make('refused', 'Meta did not accept it.');
}

export interface Call {
  method: 'GET' | 'POST' | 'DELETE';
  /** Path below the version, or with `plain` the whole path below the host. */
  path: string;
  params?: Record<string, string>;
  /** A token, and the app secret its proof is made with. */
  token?: string;
  secret?: string;
  /** One picture to upload. */
  file?: { name: string; bytes: Uint8Array; type: string };
  /** Words that must not appear in an error message (picture addresses). */
  hide?: readonly string[];
  ms?: number;
}

export const appSecretProof = (token: string, secret: string): string => createHmac('sha256', secret).update(token).digest('hex');

export async function call(c: Call): Promise<Record<string, any>> {
  const base = graphBase();
  if (!base) throw new MetaProblem('refused', 'The Meta address is not set up.', 0, 0, true);
  const params: Record<string, string> = { ...c.params };
  if (c.token) {
    params.access_token = c.token;
    if (c.secret) params.appsecret_proof = appSecretProof(c.token, c.secret);
  }
  const url = new URL(`${base}/${GRAPH_VERSION}/${c.path}`);
  let body: FormData | URLSearchParams | undefined;
  if (c.method === 'POST') {
    if (c.file) {
      body = new FormData();
      for (const [k, v] of Object.entries(params)) body.set(k, v);
      body.set('source', new Blob([c.file.bytes as Uint8Array<ArrayBuffer>], { type: c.file.type }), c.file.name);
    } else body = new URLSearchParams(params);
  } else for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  let res: Response | undefined;
  let text: string | null = '';
  try {
    await withDeadline(c.ms ?? REQUEST_MS, async (signal) => {
      res = await fetch(url, { method: c.method, headers: { Accept: 'application/json', 'User-Agent': 'IMConnected' }, body, signal, redirect: 'manual' });
      text = await answerText(res, signal, ANSWER_MAX);
    });
  } catch (err) {
    const certain = !res && neverSent(err);
    throw new MetaProblem(certain ? 'refused' : 'unknown', certain ? 'Meta could not be reached.' : 'Meta did not answer in time, or the connection broke.', 0, 0, certain);
  }
  const status = res!.status;
  let answer: unknown = null;
  try { answer = JSON.parse(text ?? ''); } catch { /* said below */ }
  if (status >= 200 && status < 300 && answer && typeof answer === 'object' && !(answer as { error?: unknown }).error) return answer as Record<string, any>;
  if (status >= 200 && status < 300 && !(answer as { error?: unknown } | null)?.error) throw new MetaProblem('unknown', 'Meta sent an answer that could not be read.');
  throw explain(status, answer, [...(c.hide ?? []), ...(c.token ? [c.token] : []), ...(c.secret ? [c.secret] : [])]);
}

/** An id from Meta that is safe to put in a path ('1234' or '1234_5678'). */
export const idOf = (value: unknown): string => (/^\d{1,30}(_\d{1,30})?$/.test(String(value ?? '')) ? String(value) : '');
/** A name from Meta as one short line of plain text. */
export const nameOf = (value: unknown): string => (typeof value === 'string' ? [...value.toWellFormed().replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim()].slice(0, 100).join('') : '');
