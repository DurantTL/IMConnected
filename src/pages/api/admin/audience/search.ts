// "Are the newer Google figures here yet?" (issue #281), asked by a Google search page that is waiting. Reads only: it
// never asks Google, says no search words, and the middleware does not count it as activity (HEARTBEAT_PATH).
import type { APIRoute } from 'astro';
import { jsonResponse } from '../../../../lib/draft-http';
import { can } from '../../../../lib/permissions';
import { OTHER_USER, otherUser } from '../../../../lib/page-user';
import { asking } from '../../../../lib/search-console';
import { readScPeriod } from '../../../../lib/search-console-rules';

export const prerender = false;

export const GET: APIRoute = ({ request, url, locals }) => {
  const user = locals.user!;
  if (!can(user, 'searchconsole.view')) return jsonResponse(404, { ok: false, error: 'Not found.' });
  if (otherUser(request.headers.get('x-page-user'), user.id)) return jsonResponse(409, { ok: false, reason: 'other_user', error: OTHER_USER });
  return jsonResponse(200, { ok: true, waiting: asking(readScPeriod(url.searchParams.get('period'))) });
};
