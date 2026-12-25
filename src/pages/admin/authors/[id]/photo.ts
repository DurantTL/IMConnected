// The profile photo for the dashboard (issue #184): it may be hidden, so it has its own guarded address.
import type { APIRoute } from 'astro';
import { getAuthor } from '../../../../lib/authors';
import { profilePhotoResponse } from '../../../../lib/profile-photo';
import { can } from '../../../../lib/permissions';

export const prerender = false;

export const GET: APIRoute = async ({ params, locals }) => {
  const id = /^\d{1,12}$/.test(params.id ?? '') ? Number(params.id) : 0;
  const a = can(locals.user, 'author.manage') && id ? getAuthor(id) : null;
  return (a && (await profilePhotoResponse('authors', a.photoFile, 'no-store'))) || new Response('Not found', { status: 404 });
};
