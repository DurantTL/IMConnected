import fs from 'node:fs';
import type { APIRoute } from 'astro';
import { adminAudioSrc, allowedAudio, audioFile, audioRefusal, audioType, freeBytes, keepAudio, tempAudioPath } from '../../../../../lib/audio-files';
import { AUDIO_LIMITS } from '../../../../../lib/audio-limits';
import { mediaDir } from '../../../../../lib/media';
import { sendAudio } from '../../../../../lib/audio-send';
import { readUpload, readWithin } from '../../../../../lib/multipart-stream';
import { getDraft, isEditable, lockedByReview, saveDraft, hasUnreadableModules } from '../../../../../lib/drafts';
import { intParam } from '../../../../../lib/draft-form';
import { loadDraftItem } from '../../../../../lib/draft-access';
import { jsonResponse, redirectTo } from '../../../../../lib/draft-http';
import { ERRORS, type ErrorCode } from '../../../../../lib/messages';
import { OTHER_USER, otherUser } from '../../../../../lib/page-user';
import { decideDraft } from '../../../../../lib/permissions';
import { audit } from '../../../../../lib/auth/audit';
import { clientIp } from '../../../../../lib/request';
import { normalizeStoryBlocks, splitMarkdownIntoModules, type StoryBlock } from '../../../../../lib/story-blocks';

export const prerender = false;

// A draft's recordings (issue #257). GET ?file= plays one (whoever may see the draft). POST is a multipart upload, streamed
// to disk: with `Accept: application/json` (the editor) it only stores the file and answers its name, and the editor puts it
// in a module, so a repeat or a lost answer adds nothing twice; a plain form (no JavaScript) also adds the module.
const MB = 1024 * 1024;
const missing = () => jsonResponse(404, { ok: false, error: 'Not found.' });
const running = new Map<number, number>();

export const GET: APIRoute = async ({ params, request, locals, url }) => {
  const id = intParam(params.id), file = url.searchParams.get('file') ?? '';
  const draft = id === null ? null : getDraft(id);
  if (!draft || decideDraft(locals.user!, 'draft.view', loadDraftItem(draft.id)) !== 'ok' || !allowedAudio(draft.id, draft.slug).has(file)) return missing();
  // The upload, or the published copy of it (a draft reopened from a live story has no upload of its own).
  const full = audioFile(file) ?? (draft.slug ? `${mediaDir()}/stories/${draft.slug}/${file}` : null);
  if (!full) return missing();
  return (await sendAudio(full, request, {
    'Content-Type': audioType(file), ETag: `"${file}"`, 'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  })) ?? missing();
};
export const HEAD = GET;

export const POST: APIRoute = async ({ params, request, locals, clientAddress }) => {
  const user = locals.user!;
  const id = intParam(params.id);
  const json = /application\/json/i.test(request.headers.get('accept') ?? '');
  const page = `/admin/drafts/${id}`;
  const discard = async () => { const reader = request.body && !request.bodyUsed ? request.body.getReader() : null; const until = Date.now() + 300_000; try { while (reader && Date.now() < until && !(await readWithin(reader)).done) { /* so the answer can be read */ } } catch { /* gone */ } };
  const refuse = async (code: ErrorCode, status = 400) => {
    await discard();
    return json ? jsonResponse(status, { ok: false, error: ERRORS[code] }) : redirectTo(id === null ? '/admin' : page, { e: code });
  };
  const mixedUp = async () => { await discard(); return json ? jsonResponse(409, { ok: false, reason: 'other_user', error: OTHER_USER }) : redirectTo(page, { e: 'other_user' }); };
  if (otherUser(request.headers.get('x-page-user'), user.id)) return mixedUp();
  const draft = id === null ? null : getDraft(id);
  const allowed = draft ? decideDraft(user, 'draft.edit', loadDraftItem(draft.id)) : 'hidden';
  if (!draft || allowed === 'hidden') { await discard(); return missing(); }
  if (allowed === 'forbidden') return lockedByReview(user, loadDraftItem(draft.id)) ? refuse('review_locked', 403) : (await discard(), jsonResponse(403, { ok: false, error: ERRORS.not_allowed }));
  if (!isEditable(draft)) return refuse('closed', 409);
  if (hasUnreadableModules(draft.id)) return refuse('modules_newer', 409);

  const length = Number(request.headers.get('content-length')) || 0;
  // Each upload may need its room twice (received, then cleaned), the ones already on their way too.
  const busy = [...running.values()].reduce((a, b) => a + b, 0), most = AUDIO_LIMITS.fileMB * MB;
  if (freeBytes() < (busy * most + (length ? Math.min(length, most) : most)) * 2 + AUDIO_LIMITS.freeReserveMB * MB) return refuse('audio_disk', 507);
  const early = audioRefusal(user.id, Math.min(length, AUDIO_LIMITS.fileMB * MB));
  // The form's text fields are counted in the length too, so only a clear excess is refused before reading.
  if (early && audioRefusal(user.id, Math.max(0, length - MB))) return refuse(early, 413);
  const mine = running.get(user.id) ?? 0;
  if (mine >= AUDIO_LIMITS.atOncePerson || busy >= AUDIO_LIMITS.atOnce) return refuse('audio_busy', 429);
  running.set(user.id, mine + 1);
  const temp = tempAudioPath();
  try {
    const read = await readUpload(request, 'audio', temp, AUDIO_LIMITS.fileMB * MB);
    if (read === 'too_big') return refuse('audio_big', 413);
    if (read === 'disk') return refuse('audio_disk', 507);
    if (read === 'form_unreadable') return json ? jsonResponse(400, { ok: false, retry: true, error: ERRORS.form_unreadable }) : redirectTo(page, { e: 'form_unreadable' });
    const field = (name: string) => read.fields.get(name) ?? '';
    if (otherUser(read.fields.get('page_user') ?? null, user.id)) return mixedUp();
    if (!read.filename || !read.bytes) return refuse('audio_none');
    // Without JavaScript the module is added here, so the version is checked before anything is kept.
    const version = intParam(field('version'));
    const current = getDraft(draft.id);
    if (!json && (!current || version !== current.updatedAt)) return refuse('conflict', 409);
    const stored = await keepAudio(draft.id, user.id, temp);
    if ('error' in stored) return refuse(stored.error, stored.error.endsWith('_limit') ? 413 : 400);
    audit('draft.audio_upload', { userId: user.id, target: `draft:${draft.id}`, ip: clientIp(request, clientAddress), detail: { bytes: stored.bytes } });
    if (json) return jsonResponse(200, { ok: true, ...stored, src: adminAudioSrc(draft.id, stored.file) });
    const added = addModule(draft.id, version!, user.id, {
      id: `audio-${stored.file.slice(0, 16)}-${Date.now().toString(36)}`, type: 'audio', file: stored.file, seconds: stored.seconds, bytes: stored.bytes,
      label: field('audio_title'), caption: field('audio_caption'), transcript: field('audio_transcript'), url: '', ...(field('audio_top') ? { top: true } : {}),
    });
    return added ? redirectTo(page, { e: added }) : redirectTo(page, { n: 'audio_added' });
  } catch (err) {
    if (['ENOSPC', 'EDQUOT'].includes((err as NodeJS.ErrnoException)?.code ?? '')) return refuse('audio_disk', 507);
    throw err;
  } finally {
    fs.rmSync(temp, { force: true });
    const left = (running.get(user.id) ?? 1) - 1;
    if (left > 0) running.set(user.id, left); else running.delete(user.id);
  }
};

/** Add the module at the end of the story, through the ordinary save (version, permissions, limits, revision). */
function addModule(id: number, version: number, userId: number, block: StoryBlock): ErrorCode | null {
  const draft = getDraft(id)!;
  let blocks = draft.storyBlocks ?? [];
  if (!blocks.length && draft.body.trim()) {
    // A Markdown story becomes text modules first, as the editor does. Marker lines would be lost, so they stay as they are.
    if (/^\s*\{\{\s*(?:photo|gallery)\b/m.test(draft.body)) return 'audio_markers';
    blocks = splitMarkdownIntoModules(draft.body).map((text, i) => ({ id: `text-${i + 1}-${Date.now().toString(36)}`, type: 'text', text }));
  }
  let next: StoryBlock[];
  try { next = normalizeStoryBlocks([...blocks, block]); } catch { return 'audio_text'; }
  const result = saveDraft(id, version, { ...draft, storyBlocks: next }, new Map(), userId);
  return result.ok ? null : result.code ?? 'save_invalid';
}
