// One staged picture, for the person confirming it (issue #284). Never cached.
import type { APIRoute } from 'astro';
import { getPost } from '../../../../../../../lib/social-store';
import { mayPostIt, stagedPicture } from '../../../../../../../lib/social-send';
export const prerender = false;

export const GET: APIRoute = ({ params, locals }) => {
  const user = locals.user!;
  const post = /^\d{1,12}$/.test(params.id ?? '') ? getPost(user, Number(params.id)) : null;
  const n = /^\d$/.test(params.n ?? '') ? Number(params.n) : -1;
  const bytes = mayPostIt(user, post) ? stagedPicture(user.id, post, params.batch ?? '', n) : null;
  if (!bytes) return new Response('Not found.', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" } });
};
