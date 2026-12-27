// GET /home-media/<sha256> (issue #282): a photo a home page part shows. Served only while the SAVED layout has a shown
// part with it AND the photo library still offers it (libraryFile: not hidden, not deleted, and uploaded or on a live
// story). Sent without hidden information. Every refusal is the same 404; a layout or library that
// can't be read is 503.
import type { APIRoute } from 'astro';
import { CLEAN_VERSION, etagMatches, openCleanPhoto } from '../../lib/clean-send';
import { loadHomepageLayout } from '../../lib/homepage-layout-store';
import { libraryFile } from '../../lib/media-library';
import { SHA } from '../../lib/media-library-query';
import { PHOTO_CACHE_CONTROL } from '../../lib/photo-visibility';
import { MEDIA_TYPES } from '../../lib/media';

export const prerender = false;

const plain = (status: number, text: string) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } });

async function serve(sha: string | undefined, request: Request, head: boolean): Promise<Response> {
  let found: ReturnType<typeof libraryFile> = null;
  try {
    if (sha && SHA.test(sha) && loadHomepageLayout().blocks.some((b) => b.visible && b.part?.photos?.some((p) => p.sha === sha))) found = libraryFile(sha);
  } catch (err) {
    console.error('[photos] the database could not be read:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    return plain(503, 'Temporarily unavailable');
  }
  if (!found) return plain(404, 'Not found');
  const headers: Record<string, string> = { 'Content-Type': MEDIA_TYPES[found.ext], 'Cache-Control': PHOTO_CACHE_CONTROL, ETag: `"${CLEAN_VERSION}-${sha}"`, 'X-Content-Type-Options': 'nosniff' };
  if (etagMatches(request.headers.get('if-none-match'), headers.ETag)) {
    const { 'Content-Type': _type, ...rest } = headers;
    return new Response(null, { status: 304, headers: rest });
  }
  const photo = await openCleanPhoto(found.file);
  if (!photo || photo === 'withheld') return plain(404, 'Not found');
  headers['Content-Length'] = String(photo.size);
  if (head) {
    await photo.close();
    return new Response(null, { status: 200, headers });
  }
  return new Response(photo.stream(), { status: 200, headers });
}

export const GET: APIRoute = ({ params, request }) => serve(params.sha, request, false);
export const HEAD: APIRoute = ({ params, request }) => serve(params.sha, request, true);
