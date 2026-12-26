// "Try the new dashboard" and "Back to the current dashboard" (issue #250): a plain form post that stores the signed-in
// person's own choice. No id is taken from the request, nothing else changes, and there is nothing to version or audit.
// The middleware has checked the session, two-step sign-in and Origin, and refuses it while seeing the dashboard as a role.
import type { APIRoute } from 'astro';
import { getDb } from '../../../lib/db';
import { field, readForm } from '../../../lib/auth/form';
import { OTHER_USER, otherUser } from '../../../lib/page-user';
import { homePath } from '../../../lib/permissions';

export const prerender = false;

const say = (status: number, text: string) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

export const POST: APIRoute = async ({ request, locals }) => {
  const user = locals.user!;
  const form = await readForm(request);
  if (!form) return say(400, 'The form could not be read.');
  if (otherUser(form.get('page_user'), user.id)) return say(409, OTHER_USER);
  const to = field(form, 'to', 8);
  if (to !== 'new' && to !== 'current') return say(400, 'Choose a dashboard.');
  getDb().prepare('UPDATE users SET new_dashboard = ? WHERE id = ?').run(to === 'new' ? 1 : 0, user.id);
  return new Response(null, { status: 303, headers: { Location: homePath({ ...user, newDashboard: to === 'new' }) } });
};

export const ALL: APIRoute = () => say(405, 'Use POST.');
