// The older /images/stories/... addresses are files in the build, which the Node adapter would send by itself. This
// answers them instead, so they follow the same two rules as /media: only for a story on the site, and without hidden
// information. astro.config.mjs hooks it into the adapter.
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { CLEAN_VERSION, etagMatches, openCleanPhoto } from './clean-send';
import { keepAsked } from './asked-address';
import { archivePhotoVisible, PHOTO_CACHE_CONTROL } from './photo-visibility';

const TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif' };

/** The archive file a request path means (decoded the way the static handler decodes it), with its folder and name. */
export function archiveFile(client: string, url: string): { file: string; folder: string; name: string } | null {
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
    const parts = real.slice(root.length + 1).split(path.sep);
    if (parts.some((p) => p.startsWith('.'))) return null;
    return { file: real, folder: parts.length > 1 ? parts[0] : '', name: parts.slice(1).join('/') || parts[0] };
  } catch {
    return null;
  }
}

function end(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(res.req.method === 'HEAD' ? undefined : text);
}

/**
 * A photo that is not to be sent gets the very answer an address that never existed gets: the request is handed to the
 * app as one, so status, headers and the work done are the same whatever the method.
 */
function asUnknown(req: IncomingMessage, app: () => void): void {
  keepAsked(req);
  req.url = '/images/stories/no-such-story/no-such-photo.jpg';
  app();
}

async function send(req: IncomingMessage, res: ServerResponse, found: { file: string; folder: string; name: string }, app: () => void): Promise<void> {
  let visible: boolean;
  try {
    visible = !!found.folder && archivePhotoVisible(found.folder, found.name);
  } catch (err) {
    console.error('[photos] the database could not be read:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    return end(res, 503, 'Temporarily unavailable');
  }
  // Decided before the method: nothing about a hidden photo may differ from one that does not exist.
  if (!visible) return asUnknown(req, app);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return end(res, 405, 'Method not allowed');
  }
  const photo = await openCleanPhoto(found.file);
  if (!photo || photo === 'withheld') return asUnknown(req, app);
  const etag = `W/"${CLEAN_VERSION}-${photo.size.toString(16)}-${Math.floor(photo.mtime.getTime()).toString(16)}"`;
  const headers: Record<string, string | number> = {
    'Content-Type': TYPES[found.file.slice(found.file.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream',
    'Cache-Control': PHOTO_CACHE_CONTROL,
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

/** True when the request is for a story photo in the build and is answered here (`app` is the server's own handler). */
export function storyPhotoStatic(req: IncomingMessage, res: ServerResponse, client: string, app: () => void): boolean {
  // The file decides, not the method: the adapter's static handler would send the stored file for a POST or a DELETE too.
  const found = archiveFile(client, req.url ?? '/');
  if (!found) return false;
  send(req, res, found, app).catch((err) => {
    console.error('[photos] could not send a photo:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    if (res.headersSent) res.destroy();
    else end(res, 500, 'Internal server error');
  });
  return true;
}
