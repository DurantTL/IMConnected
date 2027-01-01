// "Is this still you?" (issue #219), asked by My profile, the review page and the home page layout (issue #282) before a form with typed text is posted, so a
// post that would be refused does not take the text with it. Changes nothing, and the middleware does not count it as
// activity (HEARTBEAT_PATH). The middleware answers signed out (401) and two-step needed (403) before this runs.
import type { APIRoute } from 'astro';
import { jsonResponse, readFormLimited, NO_STORE } from '../../../../lib/draft-http';
import { userMay } from '../../../../lib/draft-access';
import { OTHER_USER, otherUser } from '../../../../lib/page-user';

export const prerender = false;

/** What the asking screen needs, by the name it sends. */
const NEEDS: Record<string, 'author.manage' | 'homepage.manage' | 'navigation.manage' | 'appearance.manage'> = { review: 'author.manage', homepage: 'homepage.manage', navigation: 'navigation.manage', appearance: 'appearance.manage' };

export const POST: APIRoute = async ({ request, locals }) => {
  const user = locals.user!;
  if (otherUser(request.headers.get('x-page-user'), user.id)) return jsonResponse(409, { ok: false, reason: 'other_user', error: OTHER_USER });
  const form = await readFormLimited(request, 256);
  if (form === 'too_big' || !form) return jsonResponse(400, { ok: false, error: 'Bad request.' });
  if (!userMay(user.id, NEEDS[String(form.get('need'))] ?? 'profile.edit')) return jsonResponse(404, { ok: false, error: 'Not found.' });
  return new Response(null, { status: 204, headers: NO_STORE });
};
