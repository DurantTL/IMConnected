// GET /authors/<slug>/photo (issue #184): served only while the profile is visible and has a live story, so hiding it takes
// the photo off the public address at once. Kept briefly by browsers and the CDN, like a page.
import type { APIRoute } from 'astro';
import { authorNotFound } from '../../../lib/author-route';
import { profilePhotoResponse } from '../../../lib/profile-photo';
import { asUnavailable, getPublicAuthor } from '../../../lib/public-stories';
import { PUBLIC_CACHE_CONTROL } from '../../../lib/public-cache';

export const prerender = false;

async function serve(slug: string | undefined, head: boolean): Promise<Response> {
  try {
    const found = await getPublicAuthor(slug);
    return (found && (await profilePhotoResponse('authors', found.author.photoFile, PUBLIC_CACHE_CONTROL, head))) || authorNotFound();
  } catch (err) {
    return asUnavailable(err);
  }
}

export const GET: APIRoute = ({ params }) => serve(params.slug, false);
export const HEAD: APIRoute = ({ params }) => serve(params.slug, true);
