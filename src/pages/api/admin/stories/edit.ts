import { kindOn } from '../../../../lib/features';
import { storyItem } from '../../../../lib/draft-access';
import type { APIRoute } from 'astro';
import { createDraftFromStory, getDraftBySlug, isEditable, reloadDraftFromStory } from '../../../../lib/drafts';
import { loadStory, validSlug } from '../../../../lib/story-publish';
import { EditorError, ERRORS } from '../../../../lib/messages';
import { safeContentBack } from '../../../../lib/admin-back';
import { jsonResponse, readFormLimited, redirectTo } from '../../../../lib/draft-http';
import { audit } from '../../../../lib/auth/audit';
import { clientIp } from '../../../../lib/request';

import { can } from '../../../../lib/permissions';
import { getStoryBySlug } from '../../../../lib/story-store';

export const prerender = false;

// "Edit" on a published story: load its current text from the database into an editor draft linked to
// the slug (reusing the draft that already has this slug, so there is one draft per story).
export const POST: APIRoute = async ({ request, locals, clientAddress }) => {
  const user = locals.user!;
  const ip = clientIp(request, clientAddress);
  const form = await readFormLimited(request, 8 * 1024);
  // From the Content list (issue #251) the view is kept, for an error and for the editor's way back; rebuilt, never echoed.
  const from = safeContentBack(form && form !== 'too_big' ? form.get('back') : null);
  const back = from ?? '/admin/published';
  const editor = (id: number) => `/admin/drafts/${id}${from ? `?back=${encodeURIComponent(from)}` : ''}`;
  const slugValue = form && form !== 'too_big' ? form.get('slug') : null;
  const slug = typeof slugValue === 'string' ? slugValue : '';
  // Issue #177: refused before anything is looked up or loaded.
  const stored = validSlug(slug) ? getStoryBySlug(slug) : null;
  // Issue #296: its type is turned off, which is said to someone who could edit it otherwise.
  if (stored && (!kindOn(stored.announcement?.kind) || !kindOn(stored.contentType)) && can(user, 'story.edit', { ...storyItem(slug, stored.section), off: false })) return redirectTo(back, { e: 'feature_off' });
  if (!can(user, 'story.edit', storyItem(validSlug(slug) ? slug : null, stored?.section || ''))) return jsonResponse(403, { ok: false, error: ERRORS.not_allowed });
  if (!validSlug(slug)) return redirectTo(back, { e: 'slug_bad' });

  const existing = getDraftBySlug(slug);
  if (existing && isEditable(existing)) return redirectTo(editor(existing.id));

  try {
    const story = loadStory(slug);
    if (!story) return redirectTo(back, { e: 'story_missing' });
    let id: number;
    if (existing) {
      reloadDraftFromStory(existing.id, user.id, story.fields, story.photos);
      id = existing.id;
    } else {
      id = createDraftFromStory(user.id, slug, story.fields, story.photos);
    }
    audit('draft.create', { userId: user.id, target: `draft:${id}`, detail: { source: 'editor', slug }, ip });
    return redirectTo(editor(id));
  } catch (err) {
    if (err instanceof EditorError) return redirectTo(back, { e: err.code });
    console.error('[drafts] load story failed', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    return redirectTo(back, { e: 'load_failed' });
  }
};
