import type { APIRoute } from 'astro';
import path from 'node:path';
import { resolveMediaFile } from '../../lib/media';
import { CLEAN_VERSION, etagMatches, openCleanPhoto } from '../../lib/clean-send';

// GET /media/<path>: photos from DATA_DIR/media (published story photos).
// Not under /admin, so the middleware returns immediately. File names carry a content hash, hence the
// year-long immutable cache. Photos are sent without hidden information (clean-send.ts).
export const prerender = false;

const plain = (status: number, text: string) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } });
const notFound = () => plain(404, 'Not found');

async function serve(request: Request, head: boolean): Promise<Response> {
  // Use the raw path, not the decoded route parameter, so encoded traversal can't be normalised away first.
  const pathname = new URL(request.url).pathname;
  if (!pathname.startsWith('/media/')) return notFound();
  const found = resolveMediaFile(pathname.slice('/media/'.length));
  if (!found) return notFound();
  const headers: Record<string, string> = {
    'Content-Type': found.type,
    'Cache-Control': 'public, max-age=31536000, immutable',
    // Files are named by the hash of their content.
    ETag: `"${CLEAN_VERSION}-${path.basename(found.file)}"`,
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
