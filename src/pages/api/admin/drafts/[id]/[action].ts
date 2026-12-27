import { renderDocument, renderLive } from '../../../../../lib/type-render';
import { checkTranslation, makeVersion, unlinkVersion } from '../../../../../lib/translation-actions';
import { languageLost, languagesOn, translationBlocked } from '../../../../../lib/translations';
import { adminDocumentSrc } from '../../../../../lib/document-files';
import { audioFirst, mainFirst, storyBlockPhotos, walkStoryBlocks } from '../../../../../lib/story-blocks';
import { publishingRules } from '../../../../../lib/publishing';
import { adminAudioSrc } from '../../../../../lib/audio-files';
import { AUDIO_CSS } from '../../../../../lib/audio-render';
import { adminVideoSrc } from '../../../../../lib/video-files';
import { CLIP_CSS } from '../../../../../lib/video-render';
import { organization } from '../../../../../lib/organization';
import { renderAnnouncementDetails } from '../../../../../lib/announcement-render';
import { renderInlinePhoto } from '../../../../../lib/story-media-render';
import { photoFocusStyle, photoFrameHtml } from '../../../../../lib/story-blocks';
import type { APIRoute } from 'astro';
import {
  addUploadedPhotos, giveUpUpload, changePhoto, replacePhotoFile, getDraft, isEditable, listPhotos, photoCount, restoreDraft,
  saveAuditDue, saveDraft, authorPickerState, churchPickerState, tagPickerState, writeUpload, removeUploadFiles, lockedByReview, type OpResult,
} from '../../../../../lib/drafts';
import { readDraftFields, intParam } from '../../../../../lib/draft-form';
import { LINK_FIELD, SEES_ALL, choiceDropped, choiceDroppedText, type LinkKindName } from '../../../../../lib/link-choice';
import { featureOn, kindOn } from '../../../../../lib/features';
import { droppedTags } from '../../../../../lib/topic-choice';
import { publishDraftItem, rejectDraftItem } from '../../../../../lib/bulk-actions';
import { readNoteKind } from '../../../../../lib/story-notes';
import { changeReview, submitForReview } from '../../../../../lib/draft-review';
import { chicagoLocalToMs, isChicagoGap, scheduleDraft, unscheduleDraft } from '../../../../../lib/scheduled-publish';
import { ERRORS, type ErrorCode } from '../../../../../lib/messages';
import { LIMITS } from '../../../../../lib/limits';
import { intakeImage } from '../../../../../lib/photo-identity';
import { adminPhotoSrc } from '../../../../../lib/admin-photo';
import { forgetUpload, isUploadId, noteUpload, uploadState, type UploadReceipt } from '../../../../../lib/upload-receipts';
import { copyToDraft } from '../../../../../lib/media-library';
import { designProblemText, startsWithPlainLetter } from '../../../../../lib/story-design';
import { openingState } from '../../../../../lib/opening-store';
import { draftDesignState } from '../../../../../lib/story-design-state';
import { renderStoryBlocksSafe } from '../../../../../lib/story-block-render';
import { escapeHtml, restrictPreviewImages } from '../../../../../lib/markdown';
import { usesPhotoSize, PHOTO_SIZE_CSS, PHOTO_SIZE_PREVIEW_CSS } from '../../../../../lib/photo-float';
import { renderMediaMarkdown, INLINE_MEDIA_CSS } from '../../../../../lib/story-media-render';
import { audit } from '../../../../../lib/auth/audit';
import { draftKindOff, loadDraftItem } from '../../../../../lib/draft-access';
import { lastChangeSentence } from '../../../../../lib/last-change';
import { OTHER_USER, otherUser } from '../../../../../lib/page-user';
import { can, decideDraft } from '../../../../../lib/permissions';
import { clientIp } from '../../../../../lib/request';
import { jsonResponse, readFormLimited, redirectTo, siteUrl } from '../../../../../lib/draft-http';
import { groupFilter } from '../../../../../lib/groups';
import { forgetWords, keepWords } from '../../../../../lib/review-kept';

export const prerender = false;

// Every action is a POST: the middleware checks Origin and the session before this runs.

// Each action and the permission it needs (src/lib/permissions.ts).
// The private preview's look for a chosen story design (issue #193); a Standard preview is unchanged.
const DESIGN_NOTE_CSS = '.design-note{font:600 .85rem/1.5 system-ui,sans-serif;background:#fff4df;border:1px solid #a54b10;color:#6b3009;padding:8px 10px;margin:0 0 12px}';
const DESIGN_PREVIEW_CSS = 'figure{margin:16px 0}figcaption{font:.85rem/1.4 system-ui,sans-serif;color:#555;margin-top:6px}figure img{display:block}.framed div{aspect-ratio:3/2;overflow:hidden}.framed img{width:100%;height:100%;object-fit:cover}.opener .framed div{aspect-ratio:16/9}@media(min-width:600px){.design-feature .opener .framed div{aspect-ratio:2/1}}.design-feature h1{font-size:2.3rem;line-height:1.1}.design-feature .dek{font-size:1.3rem}.design-essay article{max-width:960px;margin:0 auto}.design-essay :is(h1,.dek,.by,.text){max-width:56ch;margin-inline:auto}.design-essay .essay figure:not(.framed) img{margin:0 auto;max-height:80vh}.has-drop-cap .text>p:first-child,.has-drop-cap .text>.story-module-text:first-child>p:first-child{display:flow-root}.has-drop-cap .text>p:first-child::first-letter,.has-drop-cap .text>.story-module-text:first-child>p:first-child::first-letter{float:left;font-size:3.4em;line-height:.9;font-weight:700;color:#08636d;padding:.04em .1em 0 0}';

const ACTIONS: Record<string, string> = { save: 'draft.edit', preview: 'draft.view', photos: 'draft.edit', publish: 'draft.publish', reject: 'draft.reject', restore: 'draft.restore', schedule: 'draft.schedule', unschedule: 'draft.unschedule', submit: 'draft.submit', withdraw: 'draft.withdraw', approve: 'draft.approve', changes: 'draft.request_changes', library: 'draft.edit',
  // Issue #271: versions in other languages; each operation asks for its own right.
  translation: 'draft.view' };
// Issue #179: these may post the whole editor form (no JavaScript), which is saved first so no older version is sent.
const SAVES_FIRST = new Set(['submit', 'approve', 'changes']);
// Issue #183: "Choose from library" saves the editor form the same way, then opens the picker.

export const POST: APIRoute = async ({ params, request, locals, clientAddress }) => {
  const user = locals.user!;
  const ip = clientIp(request, clientAddress);
  const id = intParam(params.id);
  const action = params.action ?? '';
  // Issue #252: a post from the Review screen (`back=review`, the only value) comes back to it.
  let fromReview = false;
  let page = `/admin/drafts/${id}`;
  // A refusal brings the person back to the page; on the Review screen it also keeps what they typed there (never a save
  // that did work), so the page can show it again.
  let posted: FormData | null = null, wordsSaved = false;
  const back = (params: NonNullable<Parameters<typeof redirectTo>[1]>) => {
    if (fromReview && params.e && id !== null && posted) keepWords(user.id, id, posted, wordsSaved);
    return redirectTo(page, params);
  };
  // Issue #182: asked before the draft is looked at, so the answer says nothing about it.
  const mixedUp = () => (/application\/json/i.test(request.headers.get('accept') ?? '')
    ? jsonResponse(409, { ok: false, reason: 'other_user', error: OTHER_USER })
    : redirectTo(id !== null && Object.hasOwn(ACTIONS, action) ? page : '/admin', { e: 'other_user' }));
  if (otherUser(request.headers.get('x-page-user'), user.id)) return mixedUp();
  const draft = id === null ? null : getDraft(id);
  // A draft this person may not open answers exactly like a missing one, before anything else is read.
  // Issue #271: with languages off there is no such action, except to check a machine translation that is still waiting.
  const allowed = draft && Object.hasOwn(ACTIONS, action) && (action !== 'translation' || languagesOn() || translationBlocked(draft.id)) ? decideDraft(user, ACTIONS[action], loadDraftItem(draft.id)) : 'hidden';
  if (!draft || allowed === 'hidden') return jsonResponse(404, { ok: false, error: 'Not found.' });
  // Issue #179: a form page left open while the draft went to review gets a plain explanation, not a JSON error.
  // Issue #296: its type is turned off. Said plainly, to someone who may open it.
  const typeOff = allowed === 'forbidden' && draftKindOff(draft.id) !== null;
  const locked = allowed === 'forbidden' && !typeOff && ACTIONS[action] === 'draft.edit' && lockedByReview(user, loadDraftItem(draft.id));
  if (allowed === 'forbidden' && !locked && !typeOff) return jsonResponse(403, { ok: false, error: ERRORS.not_allowed });
  // The editor's fetch (autosave, Save with JavaScript) sends `Accept: application/json` and keeps its JSON answers. A native
  // form post (no JavaScript) sends a browser Accept header with text/html and gets a redirect back to the editor. Anything
  // else (scripts and tests with no Accept or `*/*`) keeps JSON, as before.
  const accept = request.headers.get('accept') ?? '';
  const nativeSave = action === 'save' && !/application\/json/i.test(accept) && /text\/html/i.test(accept);
  // Issue #222: the new editor's upload asks for JSON by name; every other post of a photo keeps its redirect.
  const photosJson = action === 'photos' && /application\/json/i.test(accept);
  const isJson = (action === 'save' && !nativeSave) || action === 'preview' || photosJson;
  // An unreadable form is a broken transfer, not a wrong draft: the editor tries it again.
  const refuse = (code: ErrorCode, status = 400) => (isJson ? jsonResponse(status, { ok: false, error: ERRORS[code], ...(code === 'form_unreadable' ? { retry: true } : {}), ...(code === 'feature_off' ? { reason: code } : {}) }) : back({ e: code }));

  if (typeOff) return refuse('feature_off', 403);

  // Issue #182: "not saved" names who changed it last and when. Only reached by someone who may open the draft.
  const lastChange = () => lastChangeSentence(draft.id, user.id);
  if (locked) return isJson ? jsonResponse(403, { ok: false, locked: true, error: ERRORS.review_locked, lastChange: lastChange() }) : refuse('review_locked');

  const maxBytes = action === 'photos' ? (LIMITS.maxPhotos * LIMITS.maxPhotoMB + 2) * 1024 * 1024 : 400 * 1024;
  const form = await readFormLimited(request, maxBytes);
  if (form === 'too_big') return refuse('too_big', 413);
  if (!form) return refuse('form_unreadable');
  fromReview = form.get('back') === 'review';
  // The Review screen's group filter (issue #267) goes along, checked like any list's.
  const kept = fromReview ? groupFilter(form.get('back_group')) : '';
  const inGroup = kept ? `&group=${kept}` : '';
  if (fromReview) page = `/admin/review?draft=${draft.id}${inGroup}`;
  /** A step that finished the draft: the editor, or the Review screen's next one (which says what happened to this one). */
  const finished = (params: NonNullable<Parameters<typeof redirectTo>[1]>) => { if (fromReview) forgetWords(user.id, draft.id); return redirectTo(fromReview ? `/admin/review?done=${draft.id}${inGroup}` : page, params); };
  if (otherUser(form.get('page_user'), user.id)) return mixedUp();
  posted = form;
  const version = intParam(form.get('version'));

  /** A version-checked step the editor's fetch was refused: what the save answers, so the page handles both alike. */
  const refusedJson = (r: Extract<OpResult, { ok: false }>) => {
    // Published or rejected by someone else in the meantime is a conflict too: the typed text must be kept the same way.
    const closed = r.code === 'closed';
    const named = r.reason === 'conflict' || closed || r.code === 'review_locked';
    return jsonResponse(r.reason === 'conflict' ? 409 : r.reason === 'locked' ? 423 : r.reason === 'forbidden' ? 403 : 400, { ok: false, conflict: r.reason === 'conflict', ...(r.code === 'review_locked' ? { locked: true } : {}), ...(r.code === 'feature_off' ? { reason: r.code } : {}), ...(closed ? { closed: true } : {}), ...(r.code === 'section_not_yours' ? { fixable: true } : {}), error: r.message, ...(named ? { lastChange: lastChange() } : {}) });
  };

  if (action === 'preview') {
    // Closed drafts have disabled form fields. Preview their saved story and photo
    // focus, while editable drafts continue to preview unsaved form changes.
    let fields: ReturnType<typeof readDraftFields>['fields'] = draft;
    let focus: ReturnType<typeof readDraftFields>['photoFocus'] = new Map();
    let previewAlts = new Map<number, string>();
    let previewCaptions = new Map<number, string>();
    if (isEditable(draft)) {
      try {
        const parsed = readDraftFields(form);
        fields = parsed.fields;
        focus = parsed.photoFocus;
        previewAlts = parsed.photoAlts;
        previewCaptions = parsed.photoCaptions;
      } catch (err) {
        return jsonResponse(400, { ok: false, error: (err as Error).message });
      }
    }
    const draftPhotos = listPhotos(draft.id);
    const bulletin = fields.announcement === undefined ? draft.announcement : fields.announcement;
    const type = fields.contentType === undefined ? draft.contentType : fields.contentType; // issue #259
    let usedPreviewPhotos = new Set<number>();
    let html: string;
    const lead = bulletin || !draftPhotos[0] ? undefined : draftPhotos[0]; // the poster of a clip shown instead of it
    if (fields.storyBlocks?.length) html = await renderStoryBlocksSafe(mainFirst(audioFirst(fields.storyBlocks), type ?? ''), { preview: true, audioSrc: (file) => adminAudioSrc(draft.id, file), videoSrc: (file) => adminVideoSrc(draft.id, file), mainPoster: lead && { url: adminPhotoSrc(lead), alt: previewAlts.get(lead.id) ?? lead.alt }, flyerPhotoId: bulletin ? draftPhotos[0]?.id : undefined, resolvePhoto: (photoId) => {
      const photo = draftPhotos.find((p) => p.id === photoId);
      if (!photo) return undefined;
      const point = { ...photo, ...focus.get(photoId) };
      return { url: adminPhotoSrc(photo), alt: previewAlts.get(photo.id) ?? photo.alt, caption: previewCaptions.get(photo.id) ?? photo.caption, focalX: point.focalX, focalY: point.focalY, zoom: point.zoom, fit: point.fit, fitFill: point.fitFill };
    } });
    else {
      const rendered = await renderMediaMarkdown(fields.body, draftPhotos.map((photo) => ({ ...photo, src: adminPhotoSrc(photo), alt: previewAlts.get(photo.id) ?? photo.alt, caption: previewCaptions.get(photo.id) ?? photo.caption, ...focus.get(photo.id) })), true, bulletin ? 0 : undefined);
      html = rendered.html; usedPreviewPhotos = rendered.used;
    }
    if (type === 'document' && draft.document) html = renderDocument({ href: adminDocumentSrc(draft.id, draft.document.file), bytes: draft.document.bytes }, fields.title) + html;
    const chosen = fields.storyDesign ?? draft.storyDesign;
    // The same rule, from the same function, as the editor's note and the story page, on the form as it stands.
    const state = await draftDesignState({ chosen, announcement: !!bulletin, typed: !!type, body: fields.body, storyBlocks: fields.storyBlocks, slug: draft.slug, photos: draftPhotos.map((p) => ({ ...p, ...focus.get(p.id) })) });
    const design = chosen === 'standard' || state.problem ? 'standard' : chosen;
    const problem = chosen === 'standard' ? null : state.problem;
    const opener = draftPhotos[0];
    const designNote = problem ? `<p class="design-note"><strong>Shown as Standard.</strong> ${escapeHtml(designProblemText(problem, state.photo))}</p>` : '';
    let openerHtml = '', photosHtml = '', bodyClass = '';
    if (design !== 'standard' && design !== 'scrollScenes') {
      const figure = (p: typeof draftPhotos[number], framed: boolean) => {
        const point = { ...p, ...focus.get(p.id) };
        const src = adminPhotoSrc(p);
        const caption = previewCaptions.get(p.id) ?? p.caption;
        const crop = photoFocusStyle(point);
        return `<figure${framed || crop || point.fit === 'contain' ? ' class="framed"' : ''}><div${photoFrameHtml(point, src, framed ? '16/9' : '3/2')}><img src="${escapeHtml(src)}" alt="${escapeHtml(previewAlts.get(p.id) ?? p.alt)}" style="${crop ?? ''}"></div>${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''}</figure>`;
      };
      const used = (p: typeof draftPhotos[number], i: number) => (fields.storyBlocks?.length ? storyBlockPhotos(fields.storyBlocks).some((b) => b.photoId === p.id) : usedPreviewPhotos.has(i));
      openerHtml = `<div class="opener">${figure(opener, true)}</div>`;
      const rest = draftPhotos.map((p, i) => ({ p, i })).filter(({ p, i }) => i > 0 && !used(p, i)).map(({ p }) => figure(p, false)).join('');
      if (rest) photosHtml = `<section class="${design === 'photoEssay' ? 'essay' : 'others'}" aria-label="Photos">${rest}</section>`;
      bodyClass = design === 'photoEssay' ? 'design-essay' : `design-feature${(fields.dropCap ?? draft.dropCap) && startsWithPlainLetter(html) ? ' has-drop-cap' : ''}`;
    }
    // Issue #274: the preview runs no scripts and loads no fonts, so these two are only said here.
    const chosenOpeningId = fields.openingDesign ?? openingState(draft.id).chosen;
    const openingNote = [
      chosenOpeningId ? `This story opens with one of its Studio designs.${featureOn('designs') ? ' Look at it in Studio.' : ''}` : '',
      design === 'scrollScenes' ? 'Scroll scenes are shown still here: the page has each photo stay while the words move over it.' : '',
    ].filter(Boolean).map((words) => `<p class="design-note">${words}</p>`).join('');
    if (bulletin) {
      const first = draftPhotos[0];
      const hasFirst = fields.storyBlocks?.length ? storyBlockPhotos(fields.storyBlocks).some((p) => p.photoId === first?.id) : usedPreviewPhotos.has(0);
      if (first && !hasFirst) html = renderInlinePhoto({ src: adminPhotoSrc(first), alt: previewAlts.get(first.id) ?? first.alt, caption: previewCaptions.get(first.id) ?? first.caption }, true, true) + html;
      html = await renderAnnouncementDetails(bulletin, true) + html;
    }
    if (type === 'live') html = renderLive(fields.liveDetails === undefined ? draft.liveDetails : fields.liveDetails, fields.title, true) + html;
    const ownHosts = [new URL(request.url).hostname];
    try { ownHosts.push(new URL(siteUrl()).hostname); } catch { /* a malformed SITE_URL must not break the preview: the request host alone is used */ }
    html = restrictPreviewImages(html, ownHosts);
    openerHtml = restrictPreviewImages(openerHtml, ownHosts);
    photosHtml = restrictPreviewImages(photosHtml, ownHosts);
    // Issue #220: sized photos need the reader's column to wrap the same way.
    const photoSize = usesPhotoSize(fields.storyBlocks);
    if (photoSize) html = `<div class="prose">${html}</div>`;
    const byline = [fields.author, fields.authorTitle, fields.church].filter(Boolean).map(escapeHtml).join(' · ');
    const doc = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(fields.title || 'Untitled story')} — private preview</title><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https:; media-src 'self' https:"><style>body{font:17px/1.6 Georgia,serif;margin:0;padding:16px;color:#1b1b1b;background:#fff;overflow-wrap:anywhere}h1{font-size:1.7rem;line-height:1.2;margin:.2em 0}.dek{font-size:1.1rem;color:#444}.by{font:600 .85rem system-ui,sans-serif;color:#555}img{max-width:100%;height:auto}blockquote{margin:1em 0;padding-left:1em;border-left:4px solid #bbb;color:#333}a{color:#0b5cad}${designNote || openingNote ? DESIGN_NOTE_CSS : ''}${bodyClass ? DESIGN_PREVIEW_CSS : ''}</style></head><body${bodyClass ? ` class="${bodyClass}"` : ''}><article>${designNote}${openingNote}<h1>${escapeHtml(fields.title || 'Untitled')}</h1>${fields.dek ? `<p class="dek">${escapeHtml(fields.dek)}</p>` : ''}${byline ? `<p class="by">${byline}</p>` : ''}${openerHtml}${bodyClass ? `<div class="text">${html}</div>` : html || '<p><em>Nothing to preview yet.</em></p>'}${photosHtml}</article></body></html>`;
    return jsonResponse(200, { ok: true, doc: doc.replace('</head>', `<style>${INLINE_MEDIA_CSS}${AUDIO_CSS}${walkStoryBlocks(fields.storyBlocks ?? []).some((b) => b.type === 'clip') ? CLIP_CSS : ''}${photoSize ? PHOTO_SIZE_CSS + PHOTO_SIZE_PREVIEW_CSS : ''}</style></head>`) });
  }

  // Issues #184 and #185: the author profile and church page menus as this person may now see them, and which of their
  // choices the save kept out. A redirect carries those along (`dropped`), so the message is never lost.
  const linkStates = () => {
    const stored = getDraft(draft.id)!;
    return { author: authorPickerState(user, stored), church: churchPickerState(user, stored) };
  };
  let dropped: LinkKindName[] = [];
  const lost = () => (dropped.length ? { dropped: dropped.join(',') } : {});

  // The editor form as it stands, saved under the version check. Returns a finished response when it cannot be.
  const saveFields = (): { updatedAt: number } | Response => {
    if (version === null) return refuse('stale_page');
    // Issue #296: a page opened before a type or the newsletter was turned off can still choose it. That is said, never lost.
    const asked = form.get('announcementKind');
    if (typeof asked === 'string' && !kindOn(asked)) return refuse('type_off');
    const issue = draft.newsletterIssue, issueLost = !featureOn('newsletter') && form.has('newsletterIssuePresent')
      && (String(form.get('newsletterIssue') ?? '') !== String(issue?.number ?? '') || String(form.get('newsletterPosition') ?? '') !== String(issue?.position ?? ''));
    let parsed;
    // Posted values for things this person may not set are dropped before they are even read (saveDraft keeps the stored ones).
    const item = loadDraftItem(draft.id);
    if (!can(user, 'draft.set_issue', item)) for (const name of ['newsletterIssuePresent', 'newsletterIssue', 'newsletterPosition']) form.delete(name);
    if (!can(user, 'draft.feature', item)) form.delete('featured');
    try {
      parsed = readDraftFields(form);
      // Issue #252: a form that holds only some of the fields (`partial=1`, the Review screen) leaves the others as they
      // are stored. Without this an absent field would be read as emptied or unticked.
      if (form.get('partial') === '1') {
        const f = parsed.fields;
        for (const name of ['title', 'dek', 'author', 'authorTitle', 'church', 'date', 'photoCredit', 'body', 'featured'] as const) if (!form.has(name)) Object.assign(f, { [name]: draft[name] });
        if (!form.has('section')) Object.assign(f, { section: draft.section, area: draft.area });
      }
    } catch (err) {
      // The text of a field problem is free-form, so a redirect carries only a fixed code. Every plain form post (Save,
      // Submit, Approve, Request changes) is answered with a page, never JSON.
      return isJson ? jsonResponse(400, { ok: false, error: (err as Error).message }) : back({ e: 'save_invalid' });
    }
    const r = saveDraft(draft.id, version, parsed.fields, parsed.photoAlts, user.id, parsed.layout, parsed.photoFocus, parsed.photoCaptions);
    if (fromReview && r.ok) { wordsSaved = true; forgetWords(user.id, draft.id); }
    if (!r.ok && !isJson) return back({ e: r.code });
    if (!r.ok) return refusedJson(r);
    if (saveAuditDue(user.id, draft.id)) audit('draft.save', { userId: user.id, target: `draft:${draft.id}`, ip });
    const states = linkStates();
    dropped = [...(['author', 'church'] as const).filter((kind) => choiceDropped(form.get(LINK_FIELD[kind]), states[kind].offered)), ...droppedTags(form, tagPickerState(user, getDraft(draft.id)!)), ...(issueLost ? ['newsletter' as const] : []), ...(languageLost(draft.id, form.get('language')) ? ['language' as const] : [])];
    return { updatedAt: r.updatedAt };
  };

  if (action === 'save') {
    const saved = saveFields();
    if (saved instanceof Response) return saved;
    if (nativeSave) return back({ n: dropped.length ? 'saved_choice_dropped' : 'saved', ...lost() });
    // Story design (issue #193): what the editor's note needs, for the draft as just saved. Never fails a save.
    let design: Awaited<ReturnType<typeof draftDesignState>> | undefined;
    try {
      const now = getDraft(draft.id)!;
      design = await draftDesignState({ chosen: now.storyDesign, announcement: !!now.announcement, typed: !!now.contentType, body: now.body, storyBlocks: now.storyBlocks, photos: listPhotos(draft.id), slug: now.slug });
    } catch { /* the note keeps what it last showed */ }
    // Each link menu's value and note for the draft as saved. A choice that was kept out is said in the note's place.
    const states = linkStates();
    const menu = (kind: 'author' | 'church') => (dropped.includes(kind) ? { offered: states[kind].offered, note: choiceDroppedText(kind, can(user, SEES_ALL[kind])), refused: true } : states[kind]);
    // Topics and series (issue #190): what is now stored as this person sees it, and each note.
    const tags = tagPickerState(user, getDraft(draft.id)!);
    const tagMenu = (kind: 'topics' | 'series') => ({
      ...(kind === 'topics' ? { offered: tags.topics.map(String) } : { offered: tags.series, part: tags.part }),
      note: dropped.includes(kind) ? choiceDroppedText(kind, can(user, SEES_ALL[kind])) : kind === 'topics' ? tags.topicsNote : tags.seriesNote,
      ...(dropped.includes(kind) ? { refused: true } : {}),
    });
    return jsonResponse(200, { ok: true, updatedAt: saved.updatedAt, savedBy: user.name, savedAt: saved.updatedAt, author: menu('author'), church: menu('church'), topics: tagMenu('topics'), series: tagMenu('series'), ...(dropped.includes('newsletter') ? { newsletter: { refused: true, note: choiceDroppedText('newsletter', false) } } : {}), ...(dropped.includes('language') ? { language: { refused: true, note: choiceDroppedText('language', false) } } : {}), ...(design ? { design } : {}), opening: (({ note, stops, fix }) => ({ note, stops, fix }))(openingState(draft.id)) });
  }

  // The remaining actions are plain form posts and answer with a redirect back to the editor.
  if (version === null) return refuse('stale_page');
  const done = (r: OpResult, code: string) => (r.ok ? finished({ n: code, ...lost() }) : back({ e: r.code, ...lost() }));

  // ---- versions in other languages (issue #271) ----
  if (action === 'translation') {
    const op = String(form.get('op') ?? '');
    if (op !== 'check' && !languagesOn()) return jsonResponse(404, { ok: false, error: 'Not found.' });
    if (op === 'check' && !can(user, 'translation.check')) return jsonResponse(403, { ok: false, error: ERRORS.not_allowed });
    if (op === 'make') {
      const r = makeVersion(draft.id, String(form.get('new_language') ?? ''), user.id, ip);
      return r.ok ? redirectTo(`/admin/drafts/${r.id}`, { n: 'version_made' }) : back({ e: r.code });
    }
    if (op === 'check') { const r = checkTranslation(draft.id, version, user.id, ip); return r.ok ? back({ n: 'translation_checked' }) : back({ e: r.code }); }
    if (op === 'unlink') { const r = unlinkVersion(draft.id, version, user.id, ip); return r.ok ? back({ n: 'translation_unlinked' }) : back({ e: r.code }); }
    return refuse('generic');
  }

  // ---- "Choose from library" (issue #183) ----
  if (action === 'library') {
    if (!can(user, 'media.use')) return refuse('not_allowed');
    if (!isEditable(draft)) return refuse('photos_closed');
    // `title` marks a post of the editor form itself (no JavaScript): save it first, so nothing typed is lost.
    if (form.has('title')) {
      const saved = saveFields();
      if (saved instanceof Response) return saved;
      // The picker would lose the message: stay, say it, and the button can be pressed again.
      if (dropped.length) return back({ n: 'saved_choice_dropped', ...lost() });
    }
    return redirectTo(`/admin/media/pick?draft=${draft.id}`);
  }

  // Issue #252: on the Review screen one form holds the words and the buttons, so publishing, scheduling or rejecting saves
  // what was typed first (the steps below do the same for their own forms). Without it a plain post would lose the words.
  let at = version;
  if (fromReview && form.has('title') && (action === 'publish' || action === 'schedule' || action === 'reject')) {
    if (!can(user, 'draft.edit', loadDraftItem(draft.id))) return refuse('not_allowed');
    const saved = saveFields();
    if (saved instanceof Response) return saved;
    at = saved.updatedAt;
  }

  // ---- review (issue #179) ----
  if (action === 'withdraw') return done(changeReview(draft.id, version, user.id, 'withdraw', ip), 'review_withdrawn');
  if (SAVES_FIRST.has(action)) {
    // `title` marks a post of the editor form itself (the script saves first and posts only the version).
    if (form.has('title')) {
      if (!can(user, 'draft.edit', loadDraftItem(draft.id))) return refuse('not_allowed');
      const saved = saveFields();
      if (saved instanceof Response) return saved;
      at = saved.updatedAt;
    }
    if (action === 'submit') {
      const r = await submitForReview(draft.id, at, user.id, ip);
      if (!r.ok && r.missing) return back({ e: r.code, missing: r.missing.join(','), ...lost() });
      return done(r, 'review_submitted');
    }
    if (action === 'approve') return done(changeReview(draft.id, at, user.id, 'approve', ip), 'review_approved');
    const r = changeReview(draft.id, at, user.id, 'request_changes', ip, String(form.get('review_note') ?? ''));
    return done(r, r.ok && r.unscheduled ? 'review_changes_unscheduled' : 'review_changes');
  }

  if (action === 'reject') {
    const note = String(form.get('note') ?? '').slice(0, 500).trim();
    return done(rejectDraftItem(draft.id, at, user.id, note, ip), 'rejected');
  }

  // Scheduled publishing (issue #124): a person's version-checked action; the server only carries it out later. The time is
  // entered in America/Chicago, or taken from the AI agent's suggestion by an explicit click ("use_suggestion").
  if (action === 'schedule') {
    if (!isEditable(draft)) return refuse('closed');
    const fromSuggestion = String(form.get('use_suggestion') ?? '') === '1';
    if (fromSuggestion && draft.suggestedPublishAt === null) return refuse('schedule_none');
    const typed = String(form.get('publish_at') ?? '');
    // The page said which clock it meant (issue #255): after a change of the organization's zone, the same digits are another moment.
    if (!fromSuggestion && form.has('zone') && form.get('zone') !== organization().timeZone) return refuse('schedule_zone');
    if (!fromSuggestion && isChicagoGap(typed)) return refuse('schedule_gap');
    const when = fromSuggestion ? draft.suggestedPublishAt : chicagoLocalToMs(typed);
    return done(scheduleDraft(draft.id, at, user.id, when, ip, fromSuggestion ? 'suggestion' : 'chosen'), 'scheduled');
  }
  if (action === 'unschedule') {
    const r = unscheduleDraft(draft.id, version, user.id, ip);
    // Undoing a schedule comes back to that draft, not the next one.
    return back(r.ok ? { n: 'unscheduled' } : { e: r.code });
  }

  if (action === 'restore') {
    const r = restoreDraft(draft.id, version, user.id);
    if (r.ok) audit('draft.restore', { userId: user.id, target: `draft:${draft.id}`, ip });
    return done(r, 'restored');
  }

  if (action === 'photos') {
    if (!isEditable(draft)) return photosJson ? jsonResponse(400, { ok: false, closed: true, error: ERRORS.photos_closed, lastChange: lastChange() }) : refuse('photos_closed');
    const op = String(form.get('op') ?? '');
    const uploadId = photosJson && isUploadId(String(form.get('upload_id') ?? '')) ? String(form.get('upload_id')) : null;
    /** What the editor's page needs of the new photos, as the page's own list has them. */
    const arrived = (receipt: UploadReceipt) => jsonResponse(200, {
      ok: true, arrived: true, updatedAt: receipt.updatedAt,
      photos: listPhotos(draft.id).filter((p) => receipt.photoIds.includes(p.id)).map((p) => ({ id: p.id, src: p.path || /^https?:/.test(p.url ?? '') ? adminPhotoSrc(p) : '', alt: p.alt, focalX: p.focalX ?? 50, focalY: p.focalY ?? 50, zoom: p.zoom, fit: p.fit, fitFill: p.fitFill })),
    });
    // The page lost the answer to an upload and asks what became of it. "It did not arrive" has to stay true: in the same
    // step the id is given up and the version moves on, so it cannot be added later.
    if (op === 'upload_check' && uploadId) {
      const known = uploadState(user.id, draft.id, uploadId);
      if (known?.state === 'done') return arrived(known);
      if (known?.state === 'working') return jsonResponse(200, { ok: true, arrived: false, pending: true });
      if (known) return jsonResponse(200, { ok: true, arrived: false, updatedAt: known.updatedAt });
      const updatedAt = version === null ? null : giveUpUpload(draft.id, version, user.id);
      if (updatedAt === null) return jsonResponse(409, { ok: false, conflict: true, error: ERRORS.conflict, lastChange: lastChange() });
      noteUpload(user.id, draft.id, uploadId, { state: 'given-up', updatedAt });
      return jsonResponse(200, { ok: true, arrived: false, updatedAt });
    }
    if (op === 'upload') {
      if (uploadId) {
        const before = uploadState(user.id, draft.id, uploadId);
        if (before?.state === 'done') return arrived(before);
        if (before?.state === 'working') return jsonResponse(429, { ok: false, retry: true, error: 'This upload is still being worked on.' });
        if (before) return jsonResponse(409, { ok: false, error: ERRORS.upload_given_up });
      }
      const files = form.getAll('photos').filter((f): f is File => f instanceof File && f.size > 0);
      if (!files.length) return refuse('upload_none');
      if (photoCount(draft.id) + files.length > LIMITS.maxPhotos) return refuse('photo_limit');
      // "Being worked on" never outlasts this request, however it ends.
      if (uploadId) noteUpload(user.id, draft.id, uploadId, { state: 'working' });
      try {
        const stored: { rel: string; ext: string }[] = [];
        let problem: ErrorCode | null = null;
        for (const f of files) {
          if (f.size > LIMITS.maxPhotoMB * 1024 * 1024) { problem = 'photo_big'; break; }
          const bytes = new Uint8Array(await f.arrayBuffer());
          const clean = intakeImage(bytes);
          if (!clean.ok) { problem = clean.reason === 'type' ? 'photo_type' : 'photo_unclean'; break; }
          stored.push({ rel: writeUpload(draft.id, clean.bytes, clean.ext), ext: clean.ext });
        }
        if (problem) {
          removeUploadFiles(stored.map((s) => s.rel));
          return refuse(problem);
        }
        const r = addUploadedPhotos(draft.id, version, user.id, stored, () => !uploadId || uploadState(user.id, draft.id, uploadId)?.state === 'working');
        if (!photosJson) return done(r, 'uploaded');
        if (!r.ok) {
          return refusedJson(r);
        }
        const receipt = { updatedAt: r.updatedAt, photoIds: r.photoIds ?? [] };
        if (uploadId) noteUpload(user.id, draft.id, uploadId, { state: 'done', ...receipt });
        return arrived(receipt);
      } finally {
        if (uploadId && uploadState(user.id, draft.id, uploadId)?.state === 'working') forgetUpload(user.id, draft.id, uploadId);
      }
    }
    if (op.startsWith('library:')) {
      const r = copyToDraft(draft.id, version, user.id, op.slice('library:'.length), ip);
      // A success lands on the message inside the Photos card. An error has no fragment: the page brings its alert into view
      // (`library_failed` marks that it came from here).
      return r.ok ? back({ n: 'library_added', photo: String(r.photoId), hash: 'library-added' }) : back({ n: 'library_failed', e: r.code });
    }
    const m = /^(up|down|lead|delete|move|replace):(\d{1,12})$/.exec(op);
    if (!m) return refuse('photo_op');
    const photoId = Number(m[2]);
    if (!listPhotos(draft.id).some((p) => p.id === photoId)) return refuse('photo_gone');
    if (m[1] === 'replace') {
      const file = form.get(`replacement_${photoId}`);
      if (!(file instanceof File) || file.size === 0) return refuse('upload_none');
      if (file.size > LIMITS.maxPhotoMB * 1024 * 1024) return refuse('photo_big');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const clean = intakeImage(bytes);
      if (!clean.ok) return refuse(clean.reason === 'type' ? 'photo_type' : 'photo_unclean');
      const rel = writeUpload(draft.id, clean.bytes, clean.ext);
      const r = replacePhotoFile(draft.id, version, user.id, photoId, { rel, ext: clean.ext }, { ip });
      return r.ok ? back({ n: 'photo_replaced', photo: String(photoId) }) : done(r, 'photo_replaced');
    }
    // The audit entry, revision and version bump are written inside the lib transaction; this only builds the redirect.
    const moved = (r: OpResult, fallback: string, notice = 'photo_moved') => {
      const focus = m[1];
      if (!r.ok) return done(r, fallback);
      if (r.noop) return back({ n: 'photo_unchanged', photo: String(photoId), focus });
      const now = listPhotos(draft.id);
      return back({ n: r.warning ? 'photos_markers' : notice, pos: String(now.findIndex((p) => p.id === photoId) + 1), of: String(now.length), photo: String(photoId), focus });
    };
    if (m[1] === 'move') {
      const to = intParam(form.get('to'));
      if (to === null || to < 1) return refuse('photo_op');
      return moved(changePhoto(draft.id, version, user.id, 'move', photoId, to, { ip }), 'photos');
    }
    if (m[1] === 'delete') {
      const r = changePhoto(draft.id, version, user.id, 'delete', photoId, undefined, { ip });
      return r.ok && r.warning ? back({ n: 'photos_markers' }) : done(r, 'photos');
    }
    return moved(changePhoto(draft.id, version, user.id, m[1] as 'up' | 'down' | 'lead', photoId, undefined, { ip }), 'photos', 'photos');
  }

  // ---- publish ----
  // Issue #191: a public note is only ever added from the confirmation screen, which shows it first. A choice posted here
  // is refused rather than dropped, so nothing is published without the note a person asked for.
  if (readNoteKind(form.get('publishNote')) !== 'none') return back({ e: 'note_confirm' });
  // Issue #304, "ask before publishing": a press that has not been through a confirmation (an old tab) is shown one.
  if (publishingRules().ask && form.get('confirmed') !== '1') return redirectTo(`/admin/drafts/${draft.id}/publish`);
  const out = await publishDraftItem(draft.id, at, user.id, ip);
  return out.ok ? finished({ n: out.featuredKept ? 'published_featured_kept' : 'published' }) : back({ e: out.code });
};
