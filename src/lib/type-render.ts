import { audioSize } from './audio-limits';
// What a public story page adds for a content type (issue #259). Server only. A page with no type gets none of it.
import { escapeHtml } from './markdown';
import { zoneDay, zoneParts, zoneShortWords } from './organization';
import { parseStoryVideo } from './story-blocks';
import type { LiveDetails } from './content-types';

/** What the clock says now in the organization's zone, written like a stored live time. */
export function wallNow(ms: number = Date.now()): string {
  const p = zoneParts(ms);
  return `${zoneDay(ms)}T${String(p.h).padStart(2, '0')}:${String(p.mi).padStart(2, '0')}`;
}

/** "Friday, March 5, 2027 at 6:30 PM CT". The stored time is already local, so it is only formatted. */
export function liveWhen(local: string): string {
  const words = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(`${local}:00Z`));
  return `${words} ${zoneShortWords()}`;
}

export type LiveState = 'before' | 'during' | 'started' | 'after';
/** Without an end time nobody can say whether it is still going on, so after the start the words are true either way. */
export const liveState = (live: LiveDetails, now = wallNow()): LiveState =>
  live.start && now < live.start ? 'before' : !live.end ? 'started' : now < live.end ? 'during' : 'after';

/** Does the page still change with the clock? Then it is not kept in any cache. */
export const liveChanges = (live: LiveDetails | null | undefined): boolean => !!live?.start && ['before', 'during'].includes(liveState(live));

/** The box under the headline: when it begins, or the player that loads nothing until Play. '' with nothing to show. */
export function renderLive(live: LiveDetails | null | undefined, title: string, preview = false): string {
  if (!live?.start) return '';
  const video = live.url ? parseStoryVideo(live.url) : null;
  const state = liveState(live);
  const when = `<time datetime="${escapeHtml(live.start)}">${escapeHtml(liveWhen(live.start))}</time>`;
  const link = (words: string) => (video ? `<p><a class="live-link" href="${escapeHtml(video.url)}">${words} on ${video.provider}</a></p>` : '');
  if (state === 'before') return `<div class="story-live"><p class="live-when">This live stream begins ${when}.</p>${link('Open the watch page')}</div>`;
  const words = state === 'during' ? 'Watch live' : state === 'started' ? 'Watch' : 'Watch the recording';
  const player = video && !preview
    ? `<div class="story-video-player" data-video-embed="${escapeHtml(video.embed)}" data-video-title="${escapeHtml(title)}"><button type="button" class="btn" data-load-video aria-haspopup="dialog">${words}</button><p>Opens a video popup. The player loads from ${video.provider} when you press it.</p></div>`
    : '';
  const note = state === 'during' ? `Live now. It began ${when}.` : state === 'started' ? `This live stream began ${when}.` : `This live stream was held ${when}.`;
  return `<div class="story-live"><p class="live-when">${note}</p>${player}${link(words)}</div>`;
}

export const LIVE_CSS = '.story-live{max-width:37rem;margin:0 auto 32px}.story-live .live-when{font-weight:700}.story-live .live-link{display:inline-flex;align-items:center;min-height:44px}';
export const VIDEO_TYPE_CSS = '.type-main{max-width:37rem;margin:0 auto 32px}';
export const GALLERY_CSS = [
  '.type-gallery{margin:0 0 32px}',
  '.type-gallery figure{margin:0 0 28px}',
  '.type-gallery a{display:block}',
  '.type-gallery img{display:block;width:100%;height:auto;max-height:90vh;object-fit:contain}',
  '.type-gallery figcaption{margin-top:8px;overflow-wrap:anywhere}',
].join('');

/** A document item's PDF (issue #310): two plain links, so both work without JavaScript. The address is the site's own. */
export function renderDocument(link: { href: string; bytes: number }, title: string): string {
  const href = escapeHtml(link.href), name = escapeHtml(title);
  return `<div class="story-document"><p class="story-document-size">PDF, ${audioSize(link.bytes)}</p><p class="story-document-links"><a class="btn" href="${href}" aria-label="Open ${name} (PDF)">Open</a><a class="story-document-download" href="${href}?download" download aria-label="Download ${name} (PDF)">Download</a></p></div>`;
}
export const DOCUMENT_CSS = '.story-document{max-width:37rem;margin:0 auto 32px}.story-document-size{margin:0 0 8px}.story-document-links{display:flex;flex-wrap:wrap;gap:12px;margin:0}.story-document-links a{display:inline-flex;align-items:center;justify-content:center;min-height:44px;min-width:44px}.story-document-links .story-document-download{padding:0 16px;border:1px solid var(--field-line);border-radius:8px;text-decoration:none}@media print{.story-document{display:none}}';
