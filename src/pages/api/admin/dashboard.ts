// "Try the new dashboard" and "Back to the current dashboard" (issue #250): a plain form post that stores the signed-in
// person's own choice. No id is taken from the request, nothing else changes, and there is nothing to version or audit.
// The new dashboard's color choice (issue #298) comes here too: `scheme`, and the page to return to.
// The middleware has checked the session, two-step sign-in and Origin, and refuses it while seeing the dashboard as a role.
import type { APIRoute } from 'astro';
import { getDb } from '../../../lib/db';
import { field, readForm } from '../../../lib/auth/form';
import { OTHER_USER, otherUser } from '../../../lib/page-user';
import { homePath } from '../../../lib/permissions';
import { SCHEMES, type Scheme } from '../../../lib/actor-sql';
import { darkSheet } from '../../../lib/dark-sheet';
import { safeDestination } from '../../../lib/sign-in-return';

export const prerender = false;

const say = (status: number, text: string) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

export const POST: APIRoute = async ({ request, locals }) => {
  const user = locals.user!;
  const form = await readForm(request);
  if (!form) return say(400, 'The form could not be read.');
  if (otherUser(form.get('page_user'), user.id)) return say(409, OTHER_USER);
  const scheme = field(form, 'scheme', 8);
  if (scheme) {
    if (!(SCHEMES as readonly string[]).includes(scheme)) return say(400, 'Choose Device, Light or Dark.');
    getDb().prepare('UPDATE users SET color_scheme = ? WHERE id = ?').run(scheme, user.id);
    // The menu's buttons ask with a script, so the page and what is typed or staged on it stay.
    if (request.headers.get('accept') === 'application/json') return Response.json({ ok: true, scheme, sheet: darkSheet(scheme as Scheme) });
    // Back where they were: a listed page rebuilt from its parts, else a bare dashboard path, else My account.
    const back = field(form, 'back', 1000), path = back.split('?')[0];
    const where = safeDestination(back) ?? (/^\/admin(\/[a-z0-9-]+)+$/.test(path) ? path : '/admin/account?look=saved#appearance');
    return new Response(null, { status: 303, headers: { Location: where } });
  }
  const to = field(form, 'to', 8);
  if (to !== 'new' && to !== 'current') return say(400, 'Choose a dashboard.');
  getDb().prepare('UPDATE users SET new_dashboard = ? WHERE id = ?').run(to === 'new' ? 1 : 0, user.id);
  return new Response(null, { status: 303, headers: { Location: homePath({ ...user, newDashboard: to === 'new' }) } });
};

export const ALL: APIRoute = () => say(405, 'Use POST.');
