// The two routes for a draft's own recordings and clips (issues #257, #258). GET ?file= plays one (whoever may see the
// draft). POST is a multipart upload, streamed to disk: with `Accept: application/json` (the editor) it only stores the file
// and answers its name, and the editor puts it in a module, so a repeat or a lost answer adds nothing twice; a plain form
// (no JavaScript) also adds the module.
import fs from 'node:fs';
import type { APIContext, APIRoute } from 'astro';
import { mediaDir } from './media';
import { sendAudio } from './audio-send';
import { readUpload, readWithin, type Streamed } from './multipart-stream';
import { getDraft, isEditable, lockedByReview, saveDraft, hasUnreadableModules } from './drafts';
import { intParam } from './draft-form';
import { loadDraftItem } from './draft-access';
import { jsonResponse, redirectTo } from './draft-http';
import { ERRORS, type ErrorCode } from './messages';
import { OTHER_USER, otherUser } from './page-user';
import { decideDraft } from './permissions';
import { audit } from './auth/audit';
import { clientIp } from './request';
import { normalizeStoryBlocks, splitMarkdownIntoModules, type StoryBlock } from './story-blocks';
import type { uploadStore } from './upload-store';

const MB = 1024 * 1024;
const missing = () => jsonResponse(404, { ok: false, error: 'Not found.' });

export interface MediaKind {
  name: 'audio' | 'video' | 'document';
  store: ReturnType<typeof uploadStore>;
  limits: { fileMB: number; freeReserveMB: number; atOncePerson: number; atOnce: number };
  type(file: string): string;
  textFile?: { field: string; bytes: number; read(bytes: Uint8Array): string };
  /** More headers for a file sent back (a document's name). */
  headers?(file: string): Record<string, string>;
  /** Check and keep what arrived: the editor's answer, and what a plain form adds: a module, or its own change. */
  keep(read: Streamed, draftId: number, userId: number, temp: string): Promise<{ error: ErrorCode } | { answer: Record<string, unknown>; bytes: number } & ({ block: StoryBlock } | { attach(draftId: number, version: number, userId: number): ErrorCode | null })>;
}

export function mediaRoutes(kind: MediaKind): { GET: APIRoute; POST: APIRoute } {
  const running = new Map<number, number>();
  const GET: APIRoute = async ({ params, request, locals, url }) => {
    const id = intParam(params.id), file = url.searchParams.get('file') ?? '';
    const draft = id === null ? null : getDraft(id);
    if (!draft || decideDraft(locals.user!, 'draft.view', loadDraftItem(draft.id)) !== 'ok' || !kind.store.allowed(draft.id, draft.slug).has(file)) return missing();
    // The upload, or the published copy of it (a draft reopened from a live story has no upload of its own).
    const full = kind.store.file(file) ?? (draft.slug ? `${mediaDir()}/stories/${draft.slug}/${file}` : null);
    if (!full) return missing();
    return (await sendAudio(full, request, {
      'Content-Type': kind.type(file), ETag: `"${file}"`, 'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      ...kind.headers?.(file),
    })) ?? missing();
  };

  const POST: APIRoute = async ({ params, request, locals, clientAddress }: APIContext) => {
    const user = locals.user!;
    const id = intParam(params.id);
    const json = /application\/json/i.test(request.headers.get('accept') ?? '');
    const page = `/admin/drafts/${id}`;
    const code = (suffix: string) => `${kind.name}_${suffix}` as ErrorCode;
    const discard = async () => { const reader = request.body && !request.bodyUsed ? request.body.getReader() : null; const until = Date.now() + 300_000; try { while (reader && Date.now() < until && !(await readWithin(reader)).done) { /* so the answer can be read */ } } catch { /* gone */ } };
    const refuse = async (error: ErrorCode, status = 400) => {
      await discard();
      return json ? jsonResponse(status, { ok: false, error: ERRORS[error] }) : redirectTo(id === null ? '/admin' : page, { e: error });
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
    const busy = [...running.values()].reduce((a, b) => a + b, 0), most = kind.limits.fileMB * MB;
    if (kind.store.freeBytes() < (busy * most + (length ? Math.min(length, most) : most)) * 2 + kind.limits.freeReserveMB * MB) return refuse(code('disk'), 507);
    const early = kind.store.refusal(user.id, Math.min(length, most));
    // The form's text fields are counted in the length too, so only a clear excess is refused before reading.
    if (early && kind.store.refusal(user.id, Math.max(0, length - MB))) return refuse(early, 413);
    const mine = running.get(user.id) ?? 0;
    if (mine >= kind.limits.atOncePerson || busy >= kind.limits.atOnce) return refuse(code('busy'), 429);
    running.set(user.id, mine + 1);
    const temp = kind.store.temp();
    try {
      const read = await readUpload(request, kind.name, temp, most, kind.textFile);
      if (read === 'too_big') return refuse(code('big'), 413);
      if (read === 'disk') return refuse(code('disk'), 507);
      if (read === 'form_unreadable') return json ? jsonResponse(400, { ok: false, retry: true, error: ERRORS.form_unreadable }) : redirectTo(page, { e: 'form_unreadable' });
      if (otherUser(read.fields.get('page_user') ?? null, user.id)) return mixedUp();
      if (!(read.filename && read.bytes) && !(kind.textFile && read.fields.get(kind.textFile.field))) return refuse(code('none'));
      // Without JavaScript the module is added here, so the version is checked before anything is kept.
      const version = intParam(read.fields.get('version') ?? '');
      const current = getDraft(draft.id);
      if (!json && (!current || version !== current.updatedAt)) return refuse('conflict', 409);
      const kept = await kind.keep(read, draft.id, user.id, temp);
      if ('error' in kept) return refuse(kept.error, kept.error.endsWith('_limit') ? 413 : 400);
      audit(`draft.${kind.name}_upload`, { userId: user.id, target: `draft:${draft.id}`, ip: clientIp(request, clientAddress), detail: { bytes: kept.bytes } });
      if (json && 'block' in kept) return jsonResponse(200, { ok: true, ...kept.answer });
      if ('block' in kept && !kept.block.file) return refuse(code('none'));
      const added = 'block' in kept ? addModule(draft.id, version!, user.id, kept.block) : kept.attach(draft.id, version!, user.id);
      return added ? redirectTo(page, { e: added }) : redirectTo(page, { n: `${kind.name}_added` });
    } catch (err) {
      if (['ENOSPC', 'EDQUOT'].includes((err as NodeJS.ErrnoException)?.code ?? '')) return refuse(code('disk'), 507);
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
      if (/^\s*\{\{\s*(?:photo|gallery)\b/m.test(draft.body)) return `${kind.name}_markers` as ErrorCode;
      blocks = splitMarkdownIntoModules(draft.body).map((text, i) => ({ id: `text-${i + 1}-${Date.now().toString(36)}`, type: 'text', text }));
    }
    let next: StoryBlock[];
    try { next = normalizeStoryBlocks([...blocks, block]); } catch { return `${kind.name}_text` as ErrorCode; }
    const result = saveDraft(id, version, { ...draft, storyBlocks: next }, new Map(), userId);
    return result.ok ? null : result.code ?? 'save_invalid';
  }
  return { GET, POST };
}
