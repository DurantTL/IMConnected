// A page's photo for its signed-in editors (issue #189), live or not. Never cached.
import type { APIRoute } from 'astro';
import fs from 'node:fs';
import { loadActor } from '../../../../../../lib/draft-access';
import { intParam } from '../../../../../../lib/draft-form';
import { IMAGE_TYPES } from '../../../../../../lib/image-formats.mjs';
import { getPage, pagePhotoFile } from '../../../../../../lib/pages';
import { can } from '../../../../../../lib/permissions';

export const prerender = false;

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const notFound = () => new Response('Not found', { status: 404, headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' } });

export const GET: APIRoute = ({ params, locals }) => {
  if (!can(loadActor(locals.user!.id), 'page.manage')) return new Response('Not allowed', { status: 403, headers });
  const id = intParam(params.id);
  const page = id === null ? null : getPage(id);
  const photo = page?.content.photos.find((p) => p.sha === params.sha) ?? page?.liveContent?.photos.find((p) => p.sha === params.sha);
  const file = page && photo ? pagePhotoFile(page.id, photo.sha, photo.ext) : null;
  if (!file || !photo) return notFound();
  return new Response(new Uint8Array(fs.readFileSync(file)), { headers: { ...headers, 'Content-Type': IMAGE_TYPES[photo.ext as keyof typeof IMAGE_TYPES] } });
};
