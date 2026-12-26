// The clip module as readers see it (issue #258): the browser's own player, loading nothing but the poster until Play, the
// captions, the caption line and the transcript. A figure, so "Listen to this story" skips all of it. Server only.
import { escapeHtml } from './markdown';
import type { StoryBlock } from './story-blocks';

const plain = (value: string) => escapeHtml(value.replace(/&lt;/g, '<'));

/** '' when there is nothing to play (an empty module, or an upload this caller has no address for). */
export function renderClip(b: StoryBlock, attr: string, fileSrc?: (file: string) => string, poster?: { url: string; alt: string }): string {
  const src = b.file ? fileSrc?.(b.file) : undefined;
  if (!src) return '';
  const title = b.label?.trim() || 'Video';
  const size = b.vw && b.vh ? ` width="${b.vw}" height="${b.vh}" style="aspect-ratio:${b.vw}/${b.vh}"` : '';
  const caption = b.caption?.trim() ? plain(b.caption.trim()) : '';
  const credit = b.credit?.trim() ? `<span class="story-clip-credit">Video: ${plain(b.credit.trim())}</span>` : '';
  const transcript = (b.transcript ?? '').trim();
  return `<figure class="story-module story-clip${b.wide ? ' story-clip-wide' : ''}"${attr} data-clip-module>`
    + (b.label?.trim() ? `<p class="story-clip-title">${plain(title)}</p>` : '')
    + `<video controls playsinline preload="${poster ? 'none' : 'metadata'}" src="${escapeHtml(src)}"${size}${poster ? ` poster="${escapeHtml(poster.url)}"` : ''}${b.loop ? ' muted loop data-loop' : ''} aria-label="${plain(title)}">`
    + (b.captions ? `<track kind="captions" srclang="en" label="Captions" src="${escapeHtml(fileSrc!(b.captions))}">` : '')
    + `<a href="${escapeHtml(src)}">Download the video</a></video>`
    + (poster ? `<img class="story-clip-still" src="${escapeHtml(poster.url)}" alt="${plain(poster.alt)}" loading="lazy" decoding="async">` : '')
    + (b.loop ? '<button type="button" class="story-clip-pause" hidden>Pause video</button>' : '')
    + (caption || credit ? `<figcaption class="story-clip-caption">${caption}${caption && credit ? ' ' : ''}${credit}</figcaption>` : '')
    + (transcript ? `<details class="story-clip-transcript"><summary>Read the transcript</summary><div>${transcript.split(/\r?\n\s*\n/).map((p) => `<p>${plain(p.trim())}</p>`).join('')}</div></details>` : '')
    + '</figure>';
}

/** Added to a page only when it has a clip, so every other page is byte for byte what it was. */
export const CLIP_CSS = [
  '.story-clip{margin:24px 0;clear:both}',
  '.story-clip p{margin:0 0 8px}',
  '.story-clip .story-clip-title{font-weight:700}',
  '.story-clip video{display:block;width:100%;height:auto;max-height:80vh;margin:0 auto;background:var(--ink,#14284b);border-radius:8px}',
  '.story-clip-still{display:none}',
  '.story-clip-pause{min-width:44px;min-height:44px;margin:8px 0 0;padding:4px 14px;border:1px solid var(--field-line);border-radius:8px;background:transparent;color:inherit;font:inherit;cursor:pointer}',
  '.story-clip-caption{margin:8px 0 0;font-size:.9rem;line-height:1.4;color:var(--ink-soft,#4a5560);overflow-wrap:anywhere}',
  '.story-clip-credit{display:block}',
  '.story-clip-transcript summary{display:flex;align-items:center;min-height:44px;cursor:pointer;font-weight:600}',
  '.story-clip-transcript p{white-space:pre-line}',
  'body:not(.admin) .article>figure.story-clip{max-width:37rem;margin:0 auto 32px}',
  'body:not(.admin) .article>figure.story-clip.story-clip-wide,.story-clip.story-clip-wide{position:relative;left:50%;transform:translateX(-50%);width:min(960px,calc(100vw - 32px));max-width:none}',
  '@media print{.story-clip video,.story-clip-pause{display:none!important}.story-clip-still{display:block;max-width:100%;height:auto}.story-clip-transcript::details-content{display:block;content-visibility:visible}.story-clip-transcript summary{list-style:none}}',
].join('\n');
