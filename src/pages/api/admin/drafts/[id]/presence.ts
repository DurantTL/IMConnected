// The editor's heartbeat (issue #182): "I still have this draft open", answered with who else does. In memory only. The
// middleware has checked the session, 2FA and Origin, and does NOT count this request as activity for the idle timeout.
import type { APIRoute } from 'astro';
import { getDb } from '../../../../../lib/db';
import { loadActor, loadDraftItem } from '../../../../../lib/draft-access';
import { intParam } from '../../../../../lib/draft-form';
import { jsonResponse, readFormLimited, NO_STORE } from '../../../../../lib/draft-http';
import { shownName } from '../../../../../lib/last-change';
import { OTHER_USER, otherUser } from '../../../../../lib/page-user';
import { can } from '../../../../../lib/permissions';
import { createPresence, presenceTiming } from '../../../../../lib/presence';

export const prerender = false;

const presence = createPresence({ ttl: presenceTiming(process.env).ttl });

export const POST: APIRoute = async ({ params, request, locals }) => {
  const user = locals.user!;
  // Another person's page: nobody is listed or told anything.
  if (otherUser(request.headers.get('x-page-user'), user.id)) return jsonResponse(409, { ok: false, reason: 'other_user', error: OTHER_USER });
  const id = intParam(params.id);
  const item = id === null ? null : loadDraftItem(id);
  // A draft this person may not open answers exactly like a missing one, and they stop being listed on it.
  if (id === null || !item || !can(user, 'draft.view', item)) {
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
    // Checked again each time: someone who lost access or was disabled is not named.
    const actor = loadActor(other);
    if (!can(actor, 'draft.view', item)) {
      presence.forget(id, other);
      continue;
    }
    const row = getDb().prepare('SELECT name FROM users WHERE id = ?').get(other) as { name: string } | undefined;
    others.push({ name: shownName(row?.name), editing: can(actor, 'draft.edit', item) });
  }
  return jsonResponse(200, { ok: true, others });
};
