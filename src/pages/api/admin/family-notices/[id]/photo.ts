// A notice's photo for the dashboard (issue #270): any status, to people who look after notices. Unapproved photos are
// never reachable by their public address.
import type { APIRoute } from 'astro';
import { can } from '../../../../../lib/permissions';
import { getNotice, photoPath } from '../../../../../lib/family-notices';
import { openCleanPhoto } from '../../../../../lib/clean-send';
import { IMAGE_TYPES } from '../../../../../lib/image-formats.mjs';

export const prerender = false;

const missing = () => new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

export const GET: APIRoute = async ({ locals, params }) => {
  if (!can(locals.user!, 'family.manage') || !/^[1-9]\d{0,11}$/.test(params.id ?? '')) return missing();
  const notice = getNotice(Number(params.id));
  const file = notice ? photoPath(notice) : null;
  const photo = file ? await openCleanPhoto(file) : null;
  if (!notice || !photo || photo === 'withheld') return missing();
  const ext = notice.photoFile.slice(notice.photoFile.lastIndexOf('.') + 1) as keyof typeof IMAGE_TYPES;
  return new Response(photo.stream(), { headers: { 'Content-Type': IMAGE_TYPES[ext], 'Content-Length': String(photo.size), 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
};
