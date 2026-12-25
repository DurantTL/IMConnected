// The body of a page (issue #189), with the story renderers: modules or Markdown with {{photo N}} markers. The same escaping
// and link rules as a story. `urlFor` is the only source of photo addresses (the public route, or the editor's).
import { renderStoryBlocksSafe } from './story-block-render';
import { renderMediaMarkdown } from './story-media-render';
import { storyBlockPhotos } from './story-blocks';
import type { PageContent, PagePhoto } from './pages';
import { PAGE_LABELS } from './page-words';

/** The visible line under a photo: its caption, then its credit. */
export const photoLine = (p: Pick<PagePhoto, 'caption' | 'credit'>): string => [p.caption, p.credit ? `Photo: ${p.credit}` : ''].filter(Boolean).join(' ');

export async function renderPageBody(content: PageContent, urlFor: (p: PagePhoto) => string, preview = false): Promise<{ html: string; rest: PagePhoto[] }> {
  const media = (p: PagePhoto) => ({ alt: p.alt, caption: photoLine(p), focalX: p.focalX, focalY: p.focalY, zoom: p.zoom, fit: p.fit, fitFill: p.fitFill, trusted: true });
  if (content.blocks.length) {
    const html = await renderStoryBlocksSafe(content.blocks, { preview, labels: PAGE_LABELS, resolvePhoto: (id) => { const p = content.photos.find((x) => x.id === id); return p ? { url: urlFor(p), ...media(p) } : undefined; } });
    const used = new Set(storyBlockPhotos(content.blocks).map((p) => p.photoId));
    return { html, rest: content.photos.filter((p) => !used.has(p.id)) };
  }
  const out = await renderMediaMarkdown(content.body, content.photos.map((p) => ({ src: urlFor(p), ...media(p) })), preview, undefined, PAGE_LABELS);
  return { html: out.html, rest: content.photos.filter((_, i) => !out.used.has(i)) };
}

/** A short plain description when the editor wrote none. */
export function pageDescription(content: PageContent, plain: (markdown: string) => string): string {
  if (content.description) return content.description;
  const text = plain(content.body);
  return text.length <= 200 ? text : `${text.slice(0, text.lastIndexOf(' ', 200) > 120 ? text.lastIndexOf(' ', 200) : 200)}…`;
}
