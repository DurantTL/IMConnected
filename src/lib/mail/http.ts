// The one POST every email adapter makes, and what its answer means for sending again (see Outcome in types.ts).
import { answerText, withDeadline } from '../db/deadline.mjs';
import type { Outcome } from './types';

const ANSWER_MAX = 64 * 1024;
const TLS_CODES = new Set(['CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_TLS_CERT_ALTNAME_INVALID']);

/** Did the request fail while connecting, so that nothing can have been sent? */
function neverSent(err: unknown): boolean {
  const cause = (err as { cause?: { code?: string; syscall?: string; errors?: unknown[] } })?.cause;
  const one = (e: unknown) => {
    const c = e as { code?: string; syscall?: string };
    return c?.syscall === 'connect' || c?.syscall === 'getaddrinfo' || c?.code === 'UND_ERR_CONNECT_TIMEOUT' || TLS_CODES.has(c?.code ?? '');
  };
  if (!cause) return false;
  return Array.isArray(cause.errors) && cause.errors.length ? cause.errors.every(one) : one(cause);
}

const message = (text: string): string | undefined => {
  try {
    // AWS also answers with a capital M; Microsoft Graph and Google put it under "error".
    const o = JSON.parse(text) as { message?: unknown; Message?: unknown; error?: { message?: unknown } } | null;
    const m = o?.message ?? o?.Message ?? o?.error?.message;
    return typeof m === 'string' ? m.slice(0, 1000) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * One POST, at most `ms` in all, its answer included. The status decides; an answer whose body never ends is dropped, not
 * waited for. Never throws.
 */
export async function postOnce(url: string, headers: Record<string, string>, body: string, ms: number): Promise<Outcome> {
  let res: Response | undefined;
  let text = '';
  try {
    await withDeadline(ms, async (signal) => {
      res = await fetch(url, { method: 'POST', headers, body, signal, redirect: 'manual' });
      text = (await answerText(res, signal, ANSWER_MAX)) ?? '';
    });
  } catch (err) {
    if (!res) {
      if (err instanceof Error && err.name === 'TimeoutError') return { result: 'unknown', reason: 'the email service timed out' };
      return { result: neverSent(err) ? 'refused' : 'unknown', reason: 'the email service could not be reached' };
    }
  }
  const status = res!.status;
  if (res!.ok) return { result: 'accepted', status };
  const reason = `the email service answered ${status}`;
  const detail = message(text);
  // AWS's shared throttling answer is a 400 that names itself in a header.
  const throttled = status === 400 && /^(Throttling|TooManyRequests)(Exception)?\b/.test(res!.headers.get('x-amzn-errortype') ?? '');
  if (status === 429 || throttled) {
    const after = Number(res!.headers.get('retry-after'));
    return { result: 'refused', reason, status, detail, retryAfterMs: Number.isFinite(after) && after > 0 ? after * 1000 : 1000 };
  }
  // 408, 409 and 499 can follow work already done.
  const refused = status >= 400 && status < 500 && status !== 408 && status !== 409 && status !== 499;
  return { result: refused ? 'refused' : 'unknown', reason, status, detail };
}
