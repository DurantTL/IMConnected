// Photos of live pages (issue #189): /page-media/<page id>/<sha256>.<ext>. The files are in DATA_DIR/uploads/pages, which
// /media/* cannot reach; one is served only while the page is live and its public copy uses it, so an unpublished page's
// photos are not reachable. Unknown, unpublished and malformed are the same 404. Not under /admin, so no session is read.
import type { APIRoute } from 'astro';
import fs from 'node:fs';
import { getDb } from '../../lib/db';
import { pagePhotoFile, readContent } from '../../lib/pages';
import { IMAGE_TYPES } from '../../lib/image-formats.mjs';

export const prerender = false;

const notFound = () => new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } });

function serve(request: Request, head: boolean): Response {
  const m = /^\/page-media\/([1-9]\d{0,11})\/([0-9a-f]{64})\.(jpg|png|webp|avif)$/.exec(new URL(request.url).pathname);
  if (!m) return notFound();
  const [, id, sha, ext] = m;
  try {
    const row = getDb().prepare('SELECT live_content FROM pages WHERE id = ? AND live = 1').get(Number(id)) as { live_content: string } | undefined;
    if (!row || !readContent(row.live_content).photos.some((p) => p.sha === sha && p.ext === ext)) return notFound();
    const file = pagePhotoFile(Number(id), sha, ext);
    if (!file) return notFound();
    const bytes = fs.readFileSync(file);
    return new Response(head ? null : new Uint8Array(bytes), {
      // Short: an unpublished page's photo must stop being served within minutes, like the page itself.
      headers: { 'Content-Type': IMAGE_TYPES[ext as keyof typeof IMAGE_TYPES], 'Content-Length': String(bytes.length), 'Cache-Control': 'public, max-age=60', 'X-Content-Type-Options': 'nosniff' },
    });
  } catch (err) {
    console.error('[pages] could not serve a page photo:', err instanceof Error ? err.message : err);
    return notFound();
  }
}

export const GET: APIRoute = ({ request }) => serve(request, false);
export const HEAD: APIRoute = ({ request }) => serve(request, true);
