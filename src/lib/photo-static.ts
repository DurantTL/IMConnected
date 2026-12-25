// The older /images/stories/... addresses are files in the build, which the Node adapter would send by itself. This
// answers them instead, so they are sent without hidden information like /media. astro.config.mjs hooks it into the adapter.
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { CLEAN_VERSION, etagMatches, openCleanPhoto } from './clean-send';

const TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif' };

/** The archive file a request path means (decoded the way the static handler decodes it). */
export function archiveFile(client: string, url: string): string | null {
  let wanted: string;
  try {
    wanted = path.posix.normalize(decodeURIComponent(path.posix.normalize(url.split(/[?#]/)[0])));
  } catch {
    return null;
  }
  if (wanted.includes('\0') || !wanted.includes('/stories/')) return null;
  try {
    const root = fs.realpathSync(path.join(client, 'images', 'stories'));
    const real = fs.realpathSync(path.join(client, wanted));
    if (!real.startsWith(root + path.sep) || !fs.statSync(real).isFile()) return null;
    if (real.slice(root.length + 1).split(path.sep).some((p) => p.startsWith('.'))) return null;
    return real;
  } catch {
    return null;
  }
}

function end(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(res.req.method === 'HEAD' ? undefined : text);
}

async function send(req: IncomingMessage, res: ServerResponse, file: string): Promise<void> {
  const photo = await openCleanPhoto(file);
  if (!photo || photo === 'withheld') return end(res, 404, 'Not found');
  const etag = `W/"${CLEAN_VERSION}-${photo.size.toString(16)}-${Math.floor(photo.mtime.getTime()).toString(16)}"`;
  const headers: Record<string, string | number> = {
    'Content-Type': TYPES[file.slice(file.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream',
    'Cache-Control': 'public, max-age=0',
    ETag: etag,
    'Last-Modified': photo.mtime.toUTCString(),
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
  };
  const since = Date.parse(req.headers['if-modified-since'] ?? '');
  if (etagMatches(req.headers['if-none-match'], etag) || (!req.headers['if-none-match'] && since >= Math.floor(photo.mtime.getTime() / 1000) * 1000)) {
    await photo.close();
    res.writeHead(304, headers);
    res.end();
    return;
  }
  let status = 200, first = 0, last = photo.size - 1;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  const ifRange = req.headers['if-range'];
  if (range && (range[1] || range[2]) && (!ifRange || ifRange === headers['Last-Modified'])) {
    first = range[1] ? Number(range[1]) : Math.max(0, photo.size - Number(range[2]));
    last = range[1] && range[2] ? Math.min(Number(range[2]), photo.size - 1) : photo.size - 1;
    if (first > last) {
      await photo.close();
      res.writeHead(416, { ...headers, 'Content-Range': `bytes */${photo.size}`, 'Content-Length': 0 });
      res.end();
      return;
    }
    status = 206;
    headers['Content-Range'] = `bytes ${first}-${last}/${photo.size}`;
  }
  headers['Content-Length'] = last - first + 1;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') { await photo.close(); res.end(); return; }
  const body = Readable.fromWeb(photo.stream(first, last) as Parameters<typeof Readable.fromWeb>[0]);
  body.on('error', () => res.destroy());
  res.once('close', () => body.destroy());
  body.pipe(res);
}

/** True when the request is for a story photo in the build and is answered here. */
export function storyPhotoStatic(req: IncomingMessage, res: ServerResponse, client: string): boolean {
  // The file decides, not the method: the adapter's static handler would send the stored file for a POST or a DELETE too.
  const found = archiveFile(client, req.url ?? '/');
  if (!found) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    end(res, 405, 'Method not allowed');
    return true;
  }
  send(req, res, found).catch((err) => {
    console.error('[photos] could not send a photo:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    if (res.headersSent) res.destroy();
    else end(res, 500, 'Internal server error');
  });
  return true;
}
