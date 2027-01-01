// A draft as a story page, for the new editor's canvas (issue #221) and the editor's preview (issue #347): the fields on the
// screen, or the saved ones for a draft that can't be changed, in the shape the public page draws. It only reads.
import type { AstroGlobal } from 'astro';
import { adminDocumentSrc } from './document-files';
import { featureOn } from './features';
import { adminAudioSrc } from './audio-files';
import { adminVideoSrc } from './video-files';
import { getDraft, isEditable, listPhotos, type Draft } from './drafts';
import { loadDraftItem } from './draft-access';
import { adminPhotoSrc } from './admin-photo';
import { can, decideDraft } from './permissions';
import { readDraftFields } from './draft-form';
import { readFormLimited, redirectTo } from './draft-http';
import { otherUser, OTHER_USER } from './page-user';
import { renderStoryBlocksSafe } from './story-block-render';
import { renderMediaMarkdown } from './story-media-render';
import { storyBlockPhotos, walkStoryBlocks } from './story-blocks';
import { draftDesignState } from './story-design-state';
import { draftPhotoSize } from './story-design-photo';
import { designProblemText, startsWithPlainLetter } from './story-design';
import { getIssue } from './newsletter-issues';
import { conferenceDay } from './event-spotlight';
import { isStoredSectionKey, sections } from './sections';
import { splitTopMedia } from './public-stories';
import { openingState } from './opening-store';
import { restrictPreviewImages } from './markdown';
import { siteUrl } from './draft-http';
import type { PublicStory } from './stories';

export async function draftStory(Astro: Pick<AstroGlobal, 'locals' | 'params' | 'request'>, mode: 'canvas' | 'preview') {
  const preview = mode === 'preview';
  const user = Astro.locals.user!;
  const id = /^\d{1,12}$/.test(Astro.params.id ?? '') ? Number(Astro.params.id) : null;
  const draft = id === null ? null : getDraft(id);
  const item = draft ? loadDraftItem(draft.id) : null;
  const plain = (status: number, message: string) => new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  if (!draft || decideDraft(user, 'draft.view', item!) !== 'ok') return plain(404, 'Not found.');
  // Opening this address by itself changes nothing and shows nothing.
  if (Astro.request.method !== 'POST') return redirectTo(`/admin/drafts/${draft.id}`);
  // Issue #182: a page opened by someone else on this computer is told nothing about the draft.
  if (otherUser(Astro.request.headers.get('x-page-user'), user.id)) return plain(409, OTHER_USER);
  const form = await readFormLimited(Astro.request, 400 * 1024);
  if (form === 'too_big') return plain(413, 'Too big.');
  if (!form) return plain(400, 'Could not read the form.');
  if (otherUser(form.get('page_user'), user.id)) return plain(409, OTHER_USER);

  // A closed or read-only draft is drawn as saved, an open one from the form on the screen.
  let fields: ReturnType<typeof readDraftFields>['fields'] | Draft = draft;
  let focus: ReturnType<typeof readDraftFields>['photoFocus'] = new Map();
  let alts = new Map<number, string>();
  let captions = new Map<number, string>();
  if (isEditable(draft) && can(user, 'draft.edit', item) && form.has('title')) {
    try {
      const parsed = readDraftFields(form);
      fields = parsed.fields; focus = parsed.photoFocus; alts = parsed.photoAlts; captions = parsed.photoCaptions;
    } catch (err) {
      return plain(400, (err as Error).message);
    }
  }
  // Modules from a newer version of the site are shown as readers see them: the Markdown body.
  const blocks = draft.modulesUnreadable ? undefined : fields.storyBlocks?.length ? fields.storyBlocks : undefined;
  const announcement = fields.announcement === undefined ? draft.announcement : fields.announcement;
  const contentType = fields.contentType === undefined ? draft.contentType : fields.contentType;
  const photos = listPhotos(draft.id).map((p) => ({
    ...p, ...focus.get(p.id),
    src: adminPhotoSrc(p), // the addresses the classic editor uses: a published address closes when a story is unpublished
    alt: alts.get(p.id) ?? p.alt,
    caption: captions.get(p.id) ?? p.caption,
  }));
  const used = new Set<number>();
  let html = '', audioTop = '', videoTop = '';
  if (blocks) {
    for (const ref of storyBlockPhotos(blocks)) { const at = photos.findIndex((p) => p.id === ref.photoId); if (at >= 0) used.add(at); }
    const lead = announcement ? undefined : photos[0];
    // The preview places what stands under the headline as the story page does. In the canvas it stays at its place in
    // the text, with the main photo as a clip's poster, so that it can be moved.
    const split = preview ? splitTopMedia(blocks, contentType ?? '', !!announcement) : undefined;
    // A clip shown under the headline takes the main photo's place: in the preview by the story page's own rule.
    if (split ? split.videoParts.some((b) => b.type === 'clip') && photos[0] : walkStoryBlocks(blocks).some((b) => b.type === 'clip' && b.top && b.file)) used.add(0);
    const options = {
      preview: true, // videos are shown as links only
      audioSrc: (file: string) => adminAudioSrc(draft.id, file),
      videoSrc: (file: string) => adminVideoSrc(draft.id, file),
      mainPoster: lead && { url: lead.src, alt: lead.alt },
      flyerPhotoId: announcement ? photos[0]?.id : undefined,
      resolvePhoto: (photoId: number) => { const p = photos.find((x) => x.id === photoId); return p && { url: p.src, alt: p.alt, caption: p.caption, focalX: p.focalX, focalY: p.focalY, zoom: p.zoom, fit: p.fit, fitFill: p.fitFill }; },
    };
    if (split?.audioParts.length) audioTop = await renderStoryBlocksSafe(split.audioParts, options);
    if (split?.videoParts.length) {
      videoTop = await renderStoryBlocksSafe(split.videoParts, options);
      if (split.main?.type === 'video') videoTop = `<div class="type-main">${videoTop}</div>`;
    }
    html = await renderStoryBlocksSafe(split ? split.blocks : blocks, options);
  } else {
    const rendered = await renderMediaMarkdown(fields.body, photos, true, announcement ? 0 : undefined);
    html = rendered.html;
    for (const i of rendered.used) used.add(i);
  }

  // A section a newer version added is kept and, as on the story page, named nowhere.
  const section = isStoredSectionKey(fields.section) ? fields.section : sections()[0].key;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(fields.date) ? fields.date : conferenceDay();
  const issueRef = fields.newsletterIssue === undefined ? draft.newsletterIssue : fields.newsletterIssue;
  const issue = issueRef && featureOn('newsletter') ? getIssue(issueRef.number) : null;
  const liveStream = fields.liveDetails === undefined ? draft.liveDetails : fields.liveDetails;
  const chosen = fields.storyDesign ?? draft.storyDesign;
  const story: PublicStory = {
    id: draft.slug ?? `draft-${draft.id}`,
    body: blocks ? fields.body : draft.modulesUnreadable ? draft.body : fields.body,
    data: {
      title: fields.title || (preview ? 'Untitled' : ''),
      dek: fields.dek,
      section,
      additionalSections: fields.additionalSections ?? draft.additionalSections,
      area: section === fields.section ? fields.area : '',
      author: fields.author,
      authorTitle: fields.authorTitle,
      church: fields.church,
      date: new Date(`${day}T00:00:00.000Z`),
      newsletterIssue: issue ? { number: issue.number, date: issue.date, title: issue.title ?? '', position: issueRef!.position ?? null } : undefined,
      keyPoints: fields.keyPoints ?? draft.keyPoints ?? [],
      image: photos[0]?.src || undefined,
      imageAlt: photos[0]?.alt,
      photoCredit: fields.photoCredit,
      photos: photos.slice(1).map((p) => p.src),
      photoAlts: photos.slice(1).map((p) => p.alt),
      photoFocus: photos.map((p) => ({ focalX: p.focalX ?? 50, focalY: p.focalY ?? 50, zoom: p.zoom ?? 1, fit: p.fit ?? 'cover', fitFill: p.fitFill ?? 'blur', caption: p.caption })),
      photoLayout: (form.has('photoLayout') && isEditable(draft) ? String(form.get('photoLayout')) : draft.photoLayout),
      // Scroll scenes would cut the text being typed into pieces (issue #274): the canvas edits it as a plain page.
      storyDesign: !preview && chosen === 'scrollScenes' ? 'standard' : chosen,
      dropCap: fields.dropCap ?? draft.dropCap,
      storyBlocks: blocks,
      announcement,
      // Issue #259: the label and a live stream's box; the canvas keeps a gallery's ordinary photos, so they can be moved.
      ...(contentType && (preview || contentType !== 'gallery') ? { contentType, ...(contentType === 'live' && liveStream ? { liveStream } : {}) } : {}),
      ...(contentType === 'document' && draft.document ? { documentLink: { href: adminDocumentSrc(draft.id, draft.document.file), bytes: draft.document.bytes } } : {}),
      featured: false,
    },
  };
  const sizeOf = (src: string | undefined) => { const p = photos.find((x) => x.src === src); return p ? draftPhotoSize(p, draft.slug) : undefined; };

  const notes: string[] = [];
  if (preview) {
    const ownHosts = [new URL(Astro.request.url).hostname];
    try { ownHosts.push(new URL(siteUrl()).hostname); } catch { /* a malformed SITE_URL must not break the preview: the request host alone is used */ }
    html = restrictPreviewImages(html, ownHosts) || '<p><em>Nothing to preview yet.</em></p>';
    // The same rule, from the same function, as the editor's note and the story page, on the form as it stands.
    const state = await draftDesignState({ chosen, announcement: !!announcement, typed: !!contentType, body: fields.body, storyBlocks: fields.storyBlocks, slug: draft.slug, photos: listPhotos(draft.id).map((p) => ({ ...p, ...focus.get(p.id) })) });
    if (chosen !== 'standard' && state.problem) notes.push(`Shown as Standard. ${designProblemText(state.problem, state.photo)}`);
    // Issue #274: a design made in Studio as the opening is not drawn here.
    if (fields.openingDesign ?? openingState(draft.id).chosen) notes.push(`This story opens with one of its Studio designs.${featureOn('designs') ? ' Look at it in Studio.' : ''}`);
    if (!state.problem && chosen === 'scrollScenes') notes.push('Scroll scenes are shown still here: the page has each photo stay while the words move over it.');
  }
  return { story, html, audioTop, videoTop, used, sizeOf, dropCapFits: startsWithPlainLetter(html), notes };
}
