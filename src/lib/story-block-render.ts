// Server-only module rendering. Keep the shared schema usable in the editor without pulling Markdown into its bundle.
import { escapeHtml, renderMarkdownSafe } from './markdown';
import { captionHtml } from './story-media-render';
import { renderAudio } from './audio-render';
import { renderClip } from './video-render';
import { photoStarts, photoSizeAttrs, PHOTO_CLEAR } from './photo-float';
import { parseStoryVideo, focalPoint, photoFocusStyle, photoFrameHtml, isStoryImageUrl, normalizeStoryBlocks, nextHeadingLevel, stringItems, qaItems, type HeadingContext, type StoryBlock } from './story-blocks';

export interface StoryBlockRenderOptions {
  preview?: boolean;
  /** Internal: shared by the recursion into Section columns so headings follow reading order. */
  headings?: HeadingContext;
  flyerPhotoId?: number;
  /** Other words for the gallery and unnamed photo links (pages, issue #189). Stories pass none. */
  labels?: { gallery: string; enlarge: string };
  flyerUrl?: string;
  /** Where an uploaded recording (issue #257) is played from; without it such a module shows nothing. */
  audioSrc?: (file: string) => string;
  /** The same for an uploaded clip and its captions (issue #258). */
  videoSrc?: (file: string) => string;
  /** The story's main photo: the poster of a clip shown instead of it. */
  mainPoster?: { url: string; alt?: string };
  /** The authenticated editor can resolve an image's draft photo ID without exposing it publicly. */
  /** Public pages: the caption of a published image module's photo (looked up by the story's photo order). Captions are not copied into the module JSON. */
  resolveCaption?: (block: StoryBlock) => string | undefined;
  resolvePhoto?: (photoId: number) => { url: string; /** Set only by server code for its own photo route (pages, issue #189). */ trusted?: boolean; alt?: string; caption?: string; focalX?: number; focalY?: number; zoom?: number; fit?: 'cover' | 'contain'; fitFill?: 'blur' | 'paper' | 'navy' } | undefined;
}

/**
 * Plain-text module fields (headings, list items, labels, alt text) are stored with "<" as &lt; (the body contract), so
 * turn that back into the character before escaping for HTML: the page shows the text literally, never `&amp;lt;`.
 */
const plain = (value: string) => escapeHtml(value.replace(/&lt;/g, '<'));

export async function renderStoryBlocksSafe(input: StoryBlock[], options: StoryBlockRenderOptions = {}): Promise<string> {
  const blocks = normalizeStoryBlocks(input);
  const out: string[] = [];
  const context = options.headings ?? { last: 1 };
  options = { ...options, headings: context };
  const heading = (value: string, attrs = '') => { const level = nextHeadingLevel(context); return `<h${level}${attrs}>${plain(value.trim())}</h${level}>`; };
  const isFlyer = (b: StoryBlock, url: string) => b.type === 'flyer' || options.flyerPhotoId !== undefined && b.photoId === options.flyerPhotoId || options.flyerUrl !== undefined && (b.photoIndex !== undefined ? b.photoIndex === 0 : url === options.flyerUrl);
  const starts = photoStarts(blocks);
  for (const b of blocks) {
    const attr = ` data-module-id="${escapeHtml(b.id)}"${b.align ? ` data-align="${b.align}"` : ''}${b.spacing ? ` data-spacing="${b.spacing}"` : ''}`;
    switch (b.type) {
      case 'section': {
        // One column after another: heading levels follow reading order, so column 2 must see column 1's headings and never the reverse.
        const columns: string[] = [];
        for (const column of b.content ?? []) columns.push(`<div class="story-section-column">${await renderStoryBlocksSafe(column, options)}</div>`);
        out.push(`<div class="story-module story-section" data-columns="${columns.length}"${attr}>${columns.join('')}</div>`);
        break;
      }
      case 'text': {
        const html = (await renderMarkdownSafe(b.text || '')).html;
        for (const m of html.matchAll(/<h([1-6])[\s>]/g)) context.last = Number(m[1]);
        out.push(`<div class="story-module story-module-text"${attr}>${html}</div>`);
        break;
      }
      case 'pullquote':
        if (b.text?.trim()) out.push(`<figure class="story-module story-pullquote"${attr}><blockquote><p>${plain(b.text.trim())}</p></blockquote>${b.attribution?.trim() ? `<figcaption>${plain(b.attribution.trim())}</figcaption>` : ''}</figure>`);
        break;
      case 'factbox': {
        const items = stringItems(b).filter((i) => i.trim());
        const title = b.heading?.trim() ?? '';
        if (!title && !items.length) break;
        const titleId = `fact-${b.id}`;
        out.push(`<aside class="story-module story-factbox"${title ? ` aria-labelledby="${escapeHtml(titleId)}"` : ' aria-label="Fact box"'}${attr}>${title ? heading(title, ` id="${escapeHtml(titleId)}"`) : ''}${items.length ? `<ul>${items.map((i) => `<li>${plain(i.trim())}</li>`).join('')}</ul>` : ''}</aside>`);
        break;
      }
      case 'timeline': {
        const entries = (b.entries ?? []).filter((e) => e.label.trim() || e.text.trim());
        const title = b.heading?.trim() ?? '';
        if (!title && !entries.length) break;
        out.push(`<div class="story-module story-timeline"${attr}>${title ? heading(title) : ''}${entries.length ? `<ol role="list">${entries.map((e) => `<li>${e.label.trim() ? `<p class="story-timeline-label">${plain(e.label.trim())}</p>` : ''}${e.text.trim() ? `<p class="story-timeline-text">${plain(e.text.trim())}</p>` : ''}</li>`).join('')}</ol>` : ''}</div>`);
        break;
      }
      case 'qa': {
        const pairs = qaItems(b).filter((q) => q.question.trim() || q.answer.trim());
        // Blank lines separate paragraphs; single line breaks are kept by CSS (pre-line).
        if (pairs.length) out.push(`<div class="story-module story-qa"${attr}>${pairs.map((q) => `<div class="story-qa-pair">${q.question.trim() ? heading(q.question) : ''}${q.answer.trim() ? q.answer.trim().split(/\r?\n\s*\n/).map((p) => `<p>${plain(p.trim())}</p>`).join('') : ''}</div>`).join('')}</div>`);
        break;
      }
      case 'heading': context.last = b.level || 2; out.push(`<h${b.level || 2} class="story-module"${attr}>${plain(b.text || '')}</h${b.level || 2}>`); break;
      case 'quote': out.push(`<blockquote class="story-module"${attr}>${(await renderMarkdownSafe(b.text || '')).html}</blockquote>`); break;
      case 'list': out.push(`<ul class="story-module"${attr}>${(b.items || []).map((item) => `<li>${plain(item)}</li>`).join('')}</ul>`); break;
      case 'divider': out.push(`<hr class="story-module"${attr}>`); break;
      case 'button':
        if (b.url) out.push(`<p class="story-module story-module-action"${attr}><a class="btn" href="${escapeHtml(b.url)}">${plain(b.label || b.url)}</a></p>`);
        break;
      case 'gallery': {
        const tiles = await renderStoryBlocksSafe((b.photos ?? []).map((p, i) => ({ ...p, id: `gallery-photo-${i}`, type: 'image' as const })), options);
        if (tiles) out.push(`<section class="story-module story-inline-gallery" data-columns="${b.columns ?? 2}" aria-label="${options.labels?.gallery ?? 'Story photo gallery'}"${attr}>${tiles.replace(/ data-module-id="[^"]*"/g, '')}</section>`);
        break;
      }
      case 'video': {
        const video = parseStoryVideo(b.url);
        if (!video) break;
        const label = b.label || `${video.provider} video`;
        out.push(`<div class="story-module story-module-video"${attr}>${options.preview ? '' : `<div class="story-video-player" data-video-embed="${escapeHtml(video.embed)}" data-video-title="${plain(label)}"><button type="button" class="btn" data-load-video aria-haspopup="dialog">Play video: ${plain(label)}</button><p>Opens a video popup. The player loads from ${video.provider} when you press Play.</p></div>`}<p><a href="${escapeHtml(video.url)}">Watch ${plain(label)} on ${video.provider}</a></p></div>`);
        break;
      }
      case 'clip': {
        const photo = b.photoId ? options.resolvePhoto?.(b.photoId) : undefined;
        const picture = b.top ? options.mainPoster : photo ?? (b.url ? { url: b.url, alt: b.alt } : undefined);
        const url = picture?.url ?? '';
        const usable = isStoryImageUrl(url) || (picture as { trusted?: boolean } | undefined)?.trusted || /^\/api\/admin\/photos\/\d+$/.test(url);
        const clip = renderClip(b, attr, options.videoSrc, usable ? { url, alt: picture!.alt ?? '' } : undefined);
        if (clip) out.push(clip);
        break;
      }
      case 'audio': { const audio = renderAudio(b, attr, options.audioSrc); if (audio) out.push(audio); break; }
      case 'flyer':
      case 'image': {
        const photo = b.photoId ? options.resolvePhoto?.(b.photoId) : undefined;
        const url = photo?.url || b.url || '';
        // Only the trusted callback can return a protected editor photo endpoint.
        if (!isStoryImageUrl(url) && !photo?.trusted && !(photo && /^\/api\/admin\/photos\/\d+$/.test(url))) break;
        const flyer = isFlyer(b, url);
        const x = focalPoint(photo?.focalX ?? b.focalX), y = focalPoint(photo?.focalY ?? b.focalY);
        const cropInput = { focalX: x, focalY: y, zoom: photo?.zoom ?? b.zoom, fit: photo?.fit ?? b.fit, fitFill: photo?.fitFill ?? b.fitFill };
        const crop = photoFocusStyle(cropInput);
        const whole = !flyer && cropInput.fit === 'contain';
        const alt = b.alt || photo?.alt || '';
        if (starts.get(b.id)?.lines && b !== blocks[0]) out.push(PHOTO_CLEAR);
        const linkLabel = alt.trim() ? '' : ` aria-label="${options.labels?.enlarge ?? 'Enlarge story photo'}"`;
        out.push(`<figure class="story-module story-module-image${flyer ? ' story-flyer' : ''}"${attr}${b.type === 'image' && b.placement ? ` data-placement="${b.placement}"` : ''}${photoSizeAttrs(b, starts.get(b.id)?.lines ?? 0)}><a href="${escapeHtml(url)}" data-photo${linkLabel}${photoFrameHtml(whole ? cropInput : null, url, '16/9', 'display:block;overflow:hidden;border-radius:8px;')}><img src="${escapeHtml(url)}" alt="${plain(alt)}" loading="lazy" decoding="async" style="display:block;margin:0;width:100%;${flyer ? 'height:auto;object-fit:contain;' : `aspect-ratio:16/9;object-fit:cover;${crop || 'object-position:50% 50%;'}`}"></a>${captionHtml(photo?.caption ?? options.resolveCaption?.(b))}</figure>`);
        break;
      }
    }
  }
  return out.join('\n');
}
