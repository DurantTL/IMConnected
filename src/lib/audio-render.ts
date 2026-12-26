// The audio module as readers see it (issue #257): the browser's own player, loading nothing until Play, a download link and
// the transcript. A figure, so "Listen to this story" skips all of it. Server only.
import { escapeHtml } from './markdown';
import type { StoryBlock } from './story-blocks';

const plain = (value: string) => escapeHtml(value.replace(/&lt;/g, '<'));
export const audioLength = (seconds: number) => (seconds < 60 ? `${seconds} sec` : seconds < 3600 ? `${Math.round(seconds / 60)} min` : `${Math.floor(seconds / 3600)} hr ${Math.round((seconds % 3600) / 60)} min`);
export const audioSize = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** '' when there is nothing to play (an empty module, or an upload this caller has no address for). */
export function renderAudio(b: StoryBlock, attr: string, fileSrc?: (file: string) => string): string {
  const src = b.file ? fileSrc?.(b.file) : b.url;
  if (!src) return '';
  const title = b.label?.trim() || 'Audio recording';
  const link = !b.file;
  const host = link ? new URL(src).hostname : '';
  const facts = [b.file && b.seconds ? audioLength(b.seconds) : '', b.file && b.bytes ? audioSize(b.bytes) : '', host ? `from ${host}` : ''].filter(Boolean).join(' · ');
  const download = link ? `Download audio: ${title.replace(/&lt;/g, '<')}, from ${host}` : `Download audio: ${title.replace(/&lt;/g, '<')} (${b.file!.endsWith('.mp3') ? 'MP3' : 'M4A'}${b.bytes ? `, ${audioSize(b.bytes)}` : ''})`;
  const transcript = (b.transcript ?? '').trim();
  return `<figure class="story-module story-audio"${attr} data-audio-module data-audio-title="${plain(title)}">`
    + `<p class="story-audio-title">${plain(title)}</p>${facts ? `<p class="story-audio-facts">${escapeHtml(facts)}</p>` : ''}`
    + `<audio controls preload="none" src="${escapeHtml(src)}" aria-label="${plain(title)}"></audio>`
    + `${b.caption?.trim() ? `<p class="story-audio-caption">${plain(b.caption.trim())}</p>` : ''}`
    + `<p class="story-audio-download"><a href="${escapeHtml(src)}" download rel="noopener" aria-label="${escapeHtml(download)}">Download audio</a></p>`
    + (transcript ? `<details class="story-audio-transcript"><summary>Read the transcript</summary><div>${transcript.split(/\r?\n\s*\n/).map((p) => `<p>${plain(p.trim())}</p>`).join('')}</div></details>` : '')
    + '</figure>';
}

/** Added to a page only when it has audio, so every other page is byte for byte what it was. */
export const AUDIO_CSS = [
  '.story-audio{margin:24px 0;padding:14px 16px;border:1px solid var(--line);border-radius:10px}',
  '.story-audio p{margin:0 0 8px}',
  '.story-audio .story-audio-title{font-weight:700}',
  '.story-audio .story-audio-facts,.story-audio .story-audio-caption{font-size:.9rem;color:var(--ink-soft,#4a5560)}',
  '.story-audio audio{display:block;width:100%;min-height:44px;margin:0 0 8px}',
  '.story-audio-download a,.story-audio-transcript summary{display:inline-flex;align-items:center;min-height:44px}',
  '.story-audio .story-audio-download{margin:0}',
  '.story-audio-transcript summary{display:flex;cursor:pointer;font-weight:600}',
  '.story-audio-transcript p{white-space:pre-line}',
  // Under the headline it keeps to the text column.
  'body:not(.admin) .article>figure.story-audio{max-width:37rem;margin:0 auto 32px}',
  '.audio-bar{position:fixed;left:0;right:0;bottom:0;z-index:30;display:flex;align-items:center;gap:8px;padding:8px max(12px,env(safe-area-inset-right)) calc(8px + env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left));background:var(--ink,#14284b);color:#fff}',
  '.audio-bar[hidden]{display:none}',
  '.audio-bar-title{flex:1;min-width:0;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}',
  '.audio-bar button{flex:none;min-width:44px;min-height:44px;padding:4px 12px;border:1px solid #fff;border-radius:8px;background:transparent;color:#fff;font:inherit;cursor:pointer}',
  '.audio-bar button:focus-visible{outline:3px solid #fff;outline-offset:2px}',
  '@media (prefers-reduced-motion:no-preference){.audio-bar{animation:audio-bar-in 200ms ease-out}}',
  '@keyframes audio-bar-in{from{transform:translateY(100%)}to{transform:translateY(0)}}',
  '@media print{.audio-bar,.story-audio audio,.story-audio-download{display:none!important}.story-audio-transcript::details-content{display:block;content-visibility:visible}.story-audio-transcript summary{list-style:none}}',
].join('\n');
