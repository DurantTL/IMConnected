// The one public address of a picture being posted to Instagram (issue #284): long, random, known only to Meta, and
// answering only while that posting is under way. There is no list, and every miss is the same plain 404. The bytes were
// cleaned of hidden information when they arrived. Nothing about a request is logged.
import type { APIRoute } from 'astro';
import { featureOn } from '../../lib/features';
import { offeredPicture } from '../../lib/social-send';
export const prerender = false;

const headers = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff' };

export const GET: APIRoute = ({ params }) => {
  const m = /^([A-Za-z0-9_-]{43})\.jpg$/.exec(params.file ?? '');
  const bytes = m && featureOn('social') ? offeredPicture(m[1]) : null;
  if (!bytes) return new Response('Not found.', { status: 404, headers });
  return new Response(new Uint8Array(bytes), { headers: { ...headers, 'Content-Type': 'image/jpeg', 'Content-Length': String(bytes.length), 'Content-Security-Policy': "default-src 'none'; sandbox" } });
};
