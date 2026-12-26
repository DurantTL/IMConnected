// A family notice's photo (issue #270): served only while the notice is approved and the feature on, so a taken-down
// notice's photo stops at once (and within a minute for a browser that kept it). Unknown, hidden and malformed are one
// uncached 404.
import type { APIRoute } from 'astro';
import { openCleanPhoto } from '../../../../lib/clean-send';
import { familyPagesOn, getNotice, photoPath } from '../../../../lib/family-notices';
import { IMAGE_TYPES } from '../../../../lib/image-formats.mjs';

export const prerender = false;

const plain = (status: number, text: string) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } });

async function serve(request: Request, head: boolean): Promise<Response> {
  const m = /^\/family-notices\/photo\/([1-9]\d{0,11})\/([0-9a-f]{64}\.(jpg|png|webp|avif))$/.exec(new URL(request.url).pathname);
  if (!m) return plain(404, 'Not found');
  const [, id, name, ext] = m;
  try {
    const notice = familyPagesOn() ? getNotice(Number(id)) : null;
    if (!notice || notice.status !== 'approved' || notice.photoFile !== name) return plain(404, 'Not found');
    const file = photoPath(notice);
    const photo = file ? await openCleanPhoto(file) : null;
    if (!photo || photo === 'withheld') return plain(404, 'Not found');
    if (head) await photo.close();
    return new Response(head ? null : photo.stream(), {
      headers: { 'Content-Type': IMAGE_TYPES[ext as keyof typeof IMAGE_TYPES], 'Content-Length': String(photo.size), 'Cache-Control': 'public, max-age=60', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' },
    });
  } catch (err) {
    console.error('[family] could not serve a photo:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    return plain(503, 'Temporarily unavailable');
  }
}

export const GET: APIRoute = ({ request }) => serve(request, false);
export const HEAD: APIRoute = ({ request }) => serve(request, true);
