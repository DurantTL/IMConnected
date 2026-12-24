import type { APIRoute } from 'astro';
import { getDraft, isEditable, restoreDraftRevision } from '../../../../../lib/drafts';
import { loadDraftItem } from '../../../../../lib/draft-access';
import { decideDraft } from '../../../../../lib/permissions';
import { listDraftRevisions } from '../../../../../lib/draft-revisions';
import { intParam } from '../../../../../lib/draft-form';
import { jsonResponse, readFormLimited } from '../../../../../lib/draft-http';
import { ERRORS } from '../../../../../lib/messages';
import { lastChangeSentence } from '../../../../../lib/last-change';
import { OTHER_USER, otherUser } from '../../../../../lib/page-user';
export const prerender = false;
export const GET: APIRoute = ({ params, locals }) => {
  try {
    const id = intParam(params.id), draft = id === null ? null : getDraft(id);
    if (!draft || decideDraft(locals.user, 'draft.view', loadDraftItem(draft.id)) !== 'ok') return jsonResponse(404, { ok: false, error: 'Draft not found.' });
    if (!isEditable(draft)) return jsonResponse(423, { ok: false, error: 'This draft is closed.' });
    return jsonResponse(200, { ok: true, revisions: listDraftRevisions(draft.id) });
  } catch { return jsonResponse(503, { ok: false, error: 'Revision history is unavailable.' }); }
};
export const POST: APIRoute = async ({ params, locals, request }) => {
  if (otherUser(request.headers.get('x-page-user'), locals.user!.id)) return jsonResponse(409, { ok: false, reason: 'other_user', error: OTHER_USER });
  const id = intParam(params.id);
  const allowed = id === null ? 'hidden' : decideDraft(locals.user, 'draft.edit', loadDraftItem(id));
  if (id === null || allowed === 'hidden') return jsonResponse(404, { ok: false, error: 'Draft not found.' });
  // A closed draft keeps its own 423 answer below (inside the restore); anything else not allowed is 403.
  const draft = getDraft(id);
  if (allowed === 'forbidden' && draft && isEditable(draft)) return jsonResponse(403, { ok: false, error: ERRORS.not_allowed });
  const form = await readFormLimited(request, 8192);
  if (form === 'too_big') return jsonResponse(413, { ok: false, error: 'Request is too large.' });
  if (!form) return jsonResponse(400, { ok: false, error: 'Revision request could not be read.' });
  const version = intParam(form.get('version')), revisionId = intParam(form.get('revisionId'));
  if (version === null || revisionId === null) return jsonResponse(400, { ok: false, error: 'Choose a revision and reload if this page is out of date.' });
  try {
    const result = restoreDraftRevision(id, version, revisionId, locals.user!.id);
    if (!result.ok) return jsonResponse(result.reason === 'conflict' ? 409 : result.reason === 'locked' ? 423 : result.reason === 'forbidden' ? 403 : 404, { ok: false, conflict: result.reason === 'conflict', error: result.message, ...(result.reason === 'conflict' ? { lastChange: lastChangeSentence(id, locals.user!.id) } : {}) });
    return jsonResponse(200, result);
  } catch { return jsonResponse(503, { ok: false, error: 'The revision could not be restored. Please try again.' }); }
};
export const ALL: APIRoute = () => jsonResponse(405, { ok: false, error: 'Use GET or POST.' });
