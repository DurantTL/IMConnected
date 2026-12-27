// The builder's save with JavaScript (issue #275): the whole edition as JSON, version-checked. The middleware has checked
// the session, two-step sign-in, Origin and the newsletter right; which edition is the store's to decide.
import type { APIRoute } from 'astro';
import { getEdition, keptPhotos, saveEdition } from '../../../../../lib/newsletter-store';
import { OTHER_USER, otherUser } from '../../../../../lib/page-user';
import { readFormLimited } from '../../../../../lib/draft-http';
import { clientIp } from '../../../../../lib/request';
import { centralTime } from '../../../../../lib/central-time';

export const prerender = false;
const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export const POST: APIRoute = async ({ params, request, locals, clientAddress }) => {
  const user = locals.user!;
  const id = /^\d{1,12}$/.test(params.id ?? '') ? Number(params.id) : 0;
  const form = await readFormLimited(request, 600 * 1024);
  if (!form || form === 'too_big') return json(400, { ok: false, message: 'The edition is too large to save.' });
  if (otherUser(form.get('page_user'), user.id)) return json(409, { ok: false, message: OTHER_USER });
  let data: unknown;
  try { data = JSON.parse(String(form.get('data') ?? '')); } catch { return json(400, { ok: false, message: 'The edition could not be read.' }); }
  const read = (name: string) => String(form.get(name) ?? '');
  const saved = saveEdition(user.id, id, Number(read('version')), { name: read('name'), subject: read('subject'), preview: read('preview'), group: read('group'), issue: read('issue'), status: read('status'), date: read('date'), data }, clientIp(request, clientAddress));
  if (saved.ok) {
    const now = getEdition(user, id);
    return json(200, { ok: true, version: saved.value, kept: now ? keptPhotos(id, now.data) : [] });
  }
  if (saved.error === 'conflict') {
    const now = getEdition(user, id);
    return json(409, { ok: false, message: `${now?.updatedByName ?? 'Someone else'} saved this edition ${now ? `at ${centralTime(now.updatedAt)}` : 'first'}. What you have here was not saved.` });
  }
  return json(saved.error === 'hidden' ? 404 : 400, { ok: false, message: saved.message });
};
