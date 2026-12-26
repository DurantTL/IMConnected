// Quick search as JSON (issue #253), for the dialog. Read only, and asked only while a person types: it is their own
// activity, unlike the editor's heartbeat. The page sends who opened it, so a shared computer shows nobody another's list.
import type { APIRoute } from 'astro';
import { quickSearch } from '../../../lib/quick-search';
import { otherUser } from '../../../lib/page-user';

export const prerender = false;

const say = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const GET: APIRoute = ({ request, url, locals }) => {
  const user = locals.user!;
  if (!user.newDashboard) return say(404, { ok: false, error: 'Not found.' });
  if (otherUser(request.headers.get('x-page-user'), user.id)) return say(409, { ok: false, error: 'Someone else is signed in on this computer now.' });
  try {
    return say(200, { ok: true, ...quickSearch(user, url.searchParams.get('q') ?? '', !!locals.viewAs) });
  } catch (err) {
    console.error('[admin] search failed', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    return say(503, { ok: false, error: 'Search is not working just now.' });
  }
};

export const ALL: APIRoute = () => say(405, { ok: false, error: 'Use GET.' });
