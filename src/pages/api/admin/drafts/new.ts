import { isContentType } from '../../../../lib/content-types';
import { kindOn } from '../../../../lib/features';
import type { APIRoute } from 'astro';
import { createDraft } from '../../../../lib/drafts';
import { audit } from '../../../../lib/auth/audit';
import { clientIp } from '../../../../lib/request';
import { redirectTo, readFormLimited, jsonResponse } from '../../../../lib/draft-http';
import { can, groupsOf, sectionsOf } from '../../../../lib/permissions';
import { getSection, defaultArea, inSectionOrder } from '../../../../lib/sections';

export const prerender = false;

// "New story": an empty draft with source "editor". POST only (the middleware checks Origin).
export const POST: APIRoute = async ({ locals, request, clientAddress }) => {
  const user = locals.user!;
  if (!can(user, 'draft.create')) return jsonResponse(403, { error: 'You don’t have permission to do that.' });
  const form = request.body ? await readFormLimited(request, 4096) : new FormData();
  if (!form || form === 'too_big') return jsonResponse(400, { error: 'The new-draft form is unreadable or too large.' });
  const kind = form.get('kind') ?? 'story';
  if (!['story', 'announcement', 'event'].includes(String(kind)) && !isContentType(kind)) return jsonResponse(400, { error: 'Choose a story, announcement, event or one of the content types.' });
  if (!kindOn(String(kind))) return redirectTo('/admin', { e: 'feature_off' }); // issue #296
  // Issue #178: a section editor's new draft starts in their first section (they can change it, as a Contributor can).
  const mine = getSection(inSectionOrder(sectionsOf(user))[0] ?? '');
  const groups = groupsOf(user); // issue #267: someone with one conference or group starts in it
  const id = createDraft({ source: 'editor', userId: user.id, fields: { ...(groups.length === 1 ? { groupKey: groups[0] } : {}), ...(mine ? { section: mine.key, area: defaultArea(mine.key) } : {}), ...(kind === 'announcement' || kind === 'event' ? { announcement: { kind, links: [] } } : {}), ...(isContentType(kind) ? { contentType: kind } : {}) } });
  audit('draft.create', { userId: user.id, target: `draft:${id}`, detail: { source: 'editor', kind }, ip: clientIp(request, clientAddress) });
  return redirectTo(`/admin/drafts/${id}`);
};
