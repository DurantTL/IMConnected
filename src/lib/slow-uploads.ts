// How long a request may take to arrive (issue #257). Node gives every request 5 minutes, which a recording on a slow line
// needs more than. The uploads named here get 30, and are given up after a minute of silence (multipart-stream.ts); every
// other request keeps the 5, and so does an upload that has been answered (refused, signed out) but goes on sending. astro.config.mjs calls this where the adapter creates its server.
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

const SLOW = /^\/api\/admin\/drafts\/\d+\/(?:audio|video|document)\/?(?:\?|$)/;
const LONG_MS = 30 * 60_000;

export function allowSlowUploads<T extends Server>(server: T): T {
  const usual = server.requestTimeout || 300_000;
  server.requestTimeout = LONG_MS;
  server.prependListener('request', (req: IncomingMessage, res: ServerResponse) => {
    if (!req.headers['content-length'] && !req.headers['transfer-encoding']) return;
    let timer: NodeJS.Timeout | undefined;
    const limit = () => { timer = setTimeout(() => { if (!req.complete) req.destroy(); }, usual).unref(); };
    if (req.method === 'POST' && SLOW.test(req.url ?? '')) res.once('finish', limit); else limit();
    req.once('close', () => clearTimeout(timer));
  });
  return server;
}
