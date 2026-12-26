import { sitePathOff } from '../../lib/features';
import type { APIRoute } from 'astro';
import path from 'node:path';
import { resolveMediaFile } from '../../lib/media';
import { CLEAN_VERSION, etagMatches, openCleanPhoto } from '../../lib/clean-send';
import { mediaPhotoVisible, PHOTO_CACHE_CONTROL } from '../../lib/photo-visibility';

// GET /media/<path>: photos from DATA_DIR/media. Not under /admin, so the middleware returns immediately.
//   stories/<slug>/<file>  only while that story is on the site (photo-visibility.ts); kept for minutes, then revalidated
//   issues/<number>/<file> newsletter covers; a new cover is a new address, so these are kept for a year
// Nothing else is served. Hidden, unknown and malformed addresses answer the same 404. Photos are sent without hidden
// information (clean-send.ts); signed-in people see photos of unpublished stories through /api/admin/photos.
export const prerender = false;

const plain = (status: number, text: string) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } });
const notFound = () => plain(404, 'Not found');

async function serve(request: Request, head: boolean): Promise<Response> {
  // Use the raw path, not the decoded route parameter, so encoded traversal can't be normalised away first.
  const pathname = new URL(request.url).pathname;
  if (!pathname.startsWith('/media/')) return notFound();
  let rel: string;
  try { rel = decodeURIComponent(pathname.slice('/media/'.length)); } catch { return notFound(); }
  const parts = rel.split('/');
  const story = parts.length === 3 && parts[0] === 'stories';
  if (!story && !(parts.length === 3 && parts[0] === 'issues')) return notFound();
  if (!story && sitePathOff(`/media/${rel}`)) return notFound(); // newsletter covers while newsletter issues are off
  if (story) {
    try {
      if (!mediaPhotoVisible(parts[1], parts[2])) return notFound();
    } catch (err) {
      console.error('[photos] the database could not be read:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
      return plain(503, 'Temporarily unavailable');
    }
  }
  const found = resolveMediaFile(pathname.slice('/media/'.length));
  if (!found) return notFound();
  const headers: Record<string, string> = {
    'Content-Type': found.type,
    'Cache-Control': story ? PHOTO_CACHE_CONTROL : 'public, max-age=31536000, immutable',
    // Files are named by the hash of their content.
    ETag: `"${CLEAN_VERSION}-${path.basename(parts[2])}"`,
    'X-Content-Type-Options': 'nosniff',
  };
  if (etagMatches(request.headers.get('if-none-match'), headers.ETag)) {
    const { 'Content-Type': _type, ...rest } = headers;
    return new Response(null, { status: 304, headers: rest });
  }
  // Opened first and measured on the open handle, so a file removed meanwhile is a 404, never a 200 with a broken body.
  const photo = await openCleanPhoto(found.file);
  if (!photo || photo === 'withheld') return notFound();
  headers['Content-Length'] = String(photo.size);
  if (head) {
    await photo.close();
    return new Response(null, { status: 200, headers });
  }
  return new Response(photo.stream(), { status: 200, headers });
}

export const GET: APIRoute = ({ request }) => serve(request, false);
export const HEAD: APIRoute = ({ request }) => serve(request, true);
