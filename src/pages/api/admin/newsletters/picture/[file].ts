// A stored email picture, for the builder's preview and thumbnails (issue #275): signed in people with the newsletter
// right only, so a copy not yet saved in an edition can be seen.
import type { APIRoute } from 'astro';
import path from 'node:path';
import { pictureDir, pictureKnown } from '../../../../../lib/newsletter-store';
import { openCleanPhoto } from '../../../../../lib/clean-send';

export const prerender = false;

export const GET: APIRoute = async ({ params }) => {
  const file = params.file ?? '';
  const photo = pictureKnown(file) ? await openCleanPhoto(path.join(pictureDir(), file)) : null;
  if (!photo || photo === 'withheld') return new Response('Not found.', { status: 404 });
  return new Response(photo.stream(), { headers: { 'Content-Type': file.endsWith('.png') ? 'image/png' : 'image/jpeg', 'Content-Length': String(photo.size), 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
};
