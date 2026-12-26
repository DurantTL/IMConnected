// Answering a reader with a forward (issue #263). astro.config.mjs hooks this into the Node adapter, around the answer the
// site has already made: a forward is looked up only when that answer is "not found", so a page that exists always wins
// and costs nothing. Nothing in the request's host or query chooses where a reader is sent.
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { askedUrl } from './asked-address';
import { withDeadline } from './db/deadline.mjs';
import { findForward, noteHit, noteMiss } from './redirect-store';
import { neverForwarded, readPath } from './redirect-rules';

/** Short enough that a forward can be undone. */
export const FORWARD_CACHE = 'public, max-age=300';
const TRY_HEADER = 'x-imc-try';

interface Listening { address: string; port: number; encrypted: boolean; token: string }
const shared = globalThis as typeof globalThis & { __imcForwards?: Listening };
const listening = (): Listening => (shared.__imcForwards ??= { address: '', port: 0, encrypted: false, token: randomBytes(16).toString('hex') });

function answerFor(req: IncomingMessage): { status: 301 | 302; location: string } | null {
  if (req.method !== 'GET' && req.method !== 'HEAD') return null;
  try {
    const url = askedUrl(req);
    const q = url.indexOf('?');
    const read = readPath(q < 0 ? url : url.slice(0, q));
    if (!read || neverForwarded(read.key)) return null;
    // "Try an address" in the dashboard asks like a reader, but is not counted as one.
    const trying = req.headers[TRY_HEADER] === listening().token;
    const found = findForward(read, q < 0 ? '' : url.slice(q + 1));
    if (!found) {
      if (!trying && req.method === 'GET') noteMiss(read);
      return null;
    }
    if (!trying && req.method === 'GET') noteHit(found.id);
    return { status: found.permanent ? 301 : 302, location: found.location };
  } catch {
    return null; // a forward must never break the page that says "not found"
  }
}

/** Around every answer the app renders. Anything found is returned untouched. */
export function forwardMissing(req: IncomingMessage, response: Response): Response {
  const at = listening();
  const socket = req.socket as typeof req.socket | null; // gone once a body that is too large was cut off
  if (socket) {
    at.address = socket.localAddress ?? at.address;
    at.port = socket.localPort ?? at.port;
    at.encrypted = 'encrypted' in socket;
  }
  if (response.status !== 404) return response;
  const found = answerFor(req);
  if (!found) return response;
  response.body?.cancel().catch(() => {});
  return new Response(null, { status: found.status, headers: { Location: found.location, 'Cache-Control': FORWARD_CACHE } });
}

/** The same for a built page that is turned off (theme-static.ts answers it without the app). True when answered. */
export function sendForward(req: IncomingMessage, res: ServerResponse): boolean {
  const found = answerFor(req);
  if (!found) return false;
  res.writeHead(found.status, { Location: found.location, 'Cache-Control': FORWARD_CACHE, 'Content-Length': 0 });
  res.end();
  return true;
}

export interface Answer { status: number; location: string }

/**
 * What a visitor who is not signed in gets at this address right now, asked of this very server: so "Try an address" and
 * the checks on saving never say more than a reader could find out. Null when it can't be asked.
 */
export async function askAsReader(address: string, host: string): Promise<Answer | null> {
  const at = listening();
  if (!at.port || at.encrypted) return null;
  try {
    return await withDeadline(4000, (signal: AbortSignal) => new Promise<Answer>((done, failed) => {
      const request = http.request({ host: at.address || '127.0.0.1', port: at.port, path: encodeURI(address), method: 'GET', headers: { host, [TRY_HEADER]: at.token, connection: 'close' }, signal }, (res) => {
        done({ status: res.statusCode ?? 0, location: String(res.headers.location ?? '') });
        res.destroy();
      });
      request.on('error', failed);
      request.end();
    }));
  } catch {
    return null;
  }
}
