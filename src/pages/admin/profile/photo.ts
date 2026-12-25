// The photos of a person's own profile and waiting change (issue #219). No id is taken from the request: it is always the
// signed-in person's, so nobody can ask for another's.
import type { APIRoute } from 'astro';
import { getChange, profileOfUser } from '../../../lib/my-profile';
import { profilePhotoResponse } from '../../../lib/profile-photo';
import { userMay } from '../../../lib/draft-access';

export const prerender = false;

export const GET: APIRoute = async ({ url, locals }) => {
  const id = locals.user?.id;
  if (!id || !userMay(id, 'profile.edit')) return new Response('Not found', { status: 404 });
  const which = url.searchParams.get('which');
  const found = which === 'waiting' ? await profilePhotoResponse('authors/waiting', getChange(id)?.photoFile ?? '', 'no-store')
    : which === 'published' ? await profilePhotoResponse('authors', profileOfUser(id)?.photoFile ?? '', 'no-store') : null;
  return found || new Response('Not found', { status: 404 });
};
