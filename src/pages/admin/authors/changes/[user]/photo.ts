// A waiting profile photo for those who approve it (issue #219). The person themselves uses /admin/profile/photo.
import type { APIRoute } from 'astro';
import { getChange } from '../../../../../lib/my-profile';
import { profilePhotoResponse } from '../../../../../lib/profile-photo';
import { userMay } from '../../../../../lib/draft-access';

export const prerender = false;

export const GET: APIRoute = async ({ params, locals }) => {
  const person = /^\d{1,12}$/.test(params.user ?? '') ? Number(params.user) : 0;
  const change = person && locals.user && userMay(locals.user.id, 'author.manage') ? getChange(person) : null;
  return (change && await profilePhotoResponse('authors/waiting', change.photoFile, 'no-store')) || new Response('Not found', { status: 404 });
};
