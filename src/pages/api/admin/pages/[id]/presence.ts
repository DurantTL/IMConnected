// "Someone else has this page open" (the same in-memory notice as drafts, issue #182), kept apart from the drafts' map.
import type { APIRoute } from 'astro';
import { getDb } from '../../../../../lib/db';
import { loadActor } from '../../../../../lib/draft-access';
import { intParam } from '../../../../../lib/draft-form';
import { jsonResponse, readFormLimited, NO_STORE } from '../../../../../lib/draft-http';
import { shownName } from '../../../../../lib/last-change';
import { OTHER_USER, otherUser } from '../../../../../lib/page-user';
import { getPage } from '../../../../../lib/pages';
import { can } from '../../../../../lib/permissions';
import { createPresence, presenceTiming } from '../../../../../lib/presence';

export const prerender = false;

const presence = createPresence({ ttl: presenceTiming(process.env).ttl });

export const POST: APIRoute = async ({ params, request, locals }) => {
  const user = locals.user!;
  if (otherUser(request.headers.get('x-page-user'), user.id)) return jsonResponse(409, { ok: false, reason: 'other_user', error: OTHER_USER });
  const id = intParam(params.id);
  if (id === null || !can(loadActor(user.id), 'page.manage') || !getPage(id)) {
    if (id !== null) presence.forget(id, user.id);
    return jsonResponse(404, { ok: false, error: 'Not found.' });
  }
  const form = await readFormLimited(request, 1024);
  if (form === 'too_big' || !form) return jsonResponse(400, { ok: false, error: 'Bad request.' });
  const tab = String(form.get('tab') ?? '');
  const seq = intParam(form.get('n'));
  if (!/^[a-z0-9]{8,40}$/.test(tab) || seq === null) return jsonResponse(400, { ok: false, error: 'Bad request.' });
  if (form.get('leave') === '1') {
    presence.leave(id, user.id, tab, seq);
    return new Response(null, { status: 204, headers: NO_STORE });
  }
  presence.beat(id, user.id, tab, seq);
  const others: { name: string; editing: boolean }[] = [];
  for (const other of presence.others(id, user.id)) {
    if (!can(loadActor(other), 'page.manage')) { presence.forget(id, other); continue; }
    const row = getDb().prepare('SELECT name FROM users WHERE id = ?').get(other) as { name: string } | undefined;
    others.push({ name: shownName(row?.name), editing: true });
  }
  return jsonResponse(200, { ok: true, others });
};
