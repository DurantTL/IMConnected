// A copy of a picture the builder made in the browser for email (issue #275): JPEG or PNG, at most 1200 pixels wide,
// cleaned of hidden information and kept by its content. It has no public address until a saved edition mentions it.
import type { APIRoute } from 'astro';
import { PICTURE_BYTES, storePicture } from '../../../../lib/newsletter-store';
import { OTHER_USER, otherUser } from '../../../../lib/page-user';
import { readFormLimited } from '../../../../lib/draft-http';

export const prerender = false;
const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export const POST: APIRoute = async ({ request, locals }) => {
  const user = locals.user!;
  const form = await readFormLimited(request, PICTURE_BYTES + 64 * 1024);
  if (!form || form === 'too_big') return json(400, { ok: false, message: 'That picture is too large.' });
  if (otherUser(form.get('page_user'), user.id)) return json(409, { ok: false, message: OTHER_USER });
  const file = form.get('file');
  if (!(file instanceof File) || !file.size) return json(400, { ok: false, message: 'Choose a picture.' });
  const stored = storePicture(user.id, new Uint8Array(await file.arrayBuffer()), 1200);
  return stored.ok ? json(200, stored) : json(400, stored);
};
