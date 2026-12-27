import type { APIContext, APIRoute } from 'astro';
import path from 'node:path';
import { getPost, photoFile, sourceOf } from '../../../../../../lib/social-store';
import { openCleanPhoto } from '../../../../../../lib/clean-send';
import { IMAGE_TYPES } from '../../../../../../lib/image-formats.mjs';

export const prerender = false;

// A social post's photo for the person who may see the post (issue #277; the middleware guards /api/admin/*). Checked on
// every request: an unpublished story, a replaced or deleted photo, a closed edition and a hidden library photo are all the
// same 404 as an unknown address. Sent without hidden information, never cached.
const serve = async ({ params, locals }: APIContext, head: boolean): Promise<Response> => {
  const notFound = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  const id = /^\d{1,12}$/.test(params.id ?? '') ? Number(params.id) : 0;
  const post = id && locals.user ? getPost(locals.user, id) : null;
  const ref = post?.data.photos.find((p) => p.key === params.key);
  if (!post || !ref) return notFound();
  const file = photoFile(locals.user!, sourceOf(locals.user!, post.sourceKind, post.sourceRef), ref);
  const type = file ? (IMAGE_TYPES as Readonly<Record<string, string>>)[path.extname(file).slice(1)] : undefined;
  if (!file || !type) return notFound();
  const photo = await openCleanPhoto(file);
  if (!photo || photo === 'withheld') return notFound();
  const headers = { 'Content-Type': type, 'Content-Length': String(photo.size), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" };
  if (head) { await photo.close(); return new Response(null, { headers }); }
  return new Response(photo.stream(), { headers });
};

export const GET: APIRoute = (context) => serve(context, false);
export const HEAD: APIRoute = (context) => serve(context, true);
