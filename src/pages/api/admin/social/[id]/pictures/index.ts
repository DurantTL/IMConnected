// The pictures a person's browser made for one posting (issue #284), sent here before the confirmation page shows them.
import type { APIRoute } from 'astro';
import { jsonResponse, readFormLimited } from '../../../../../../lib/draft-http';
import { OTHER_USER, otherUser } from '../../../../../../lib/page-user';
import { stagePictures } from '../../../../../../lib/social-send';
import { PICTURES_MAX, UPLOAD_MAX_BYTES } from '../../../../../../lib/social-send-rules';
export const prerender = false;

export const POST: APIRoute = async ({ params, request, locals }) => {
  const user = locals.user!;
  const id = /^\d{1,12}$/.test(params.id ?? '') ? Number(params.id) : 0;
  if (otherUser(request.headers.get('x-page-user'), user.id)) return jsonResponse(409, { ok: false, error: OTHER_USER });
  const form = await readFormLimited(request, UPLOAD_MAX_BYTES + 64 * 1024);
  if (form === 'too_big') return jsonResponse(413, { ok: false, error: 'The pictures are too large together.' });
  const files = form ? form.getAll('picture') : [];
  if (!form || !files.length || files.length > PICTURES_MAX || !files.every((f) => f instanceof File)) return jsonResponse(400, { ok: false, error: 'The pictures did not arrive whole. Try again.' });
  const bytes = await Promise.all((files as File[]).map(async (f) => Buffer.from(await f.arrayBuffer())));
  const said = stagePictures(user.id, id, Number(form.get('version')), String(form.get('size') ?? ''), bytes);
  return said.ok ? jsonResponse(200, { ok: true, batch: said.value }) : jsonResponse(said.status, { ok: false, error: said.message });
};
