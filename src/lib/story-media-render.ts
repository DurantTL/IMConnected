import { markdownToMdast } from 'satteri';
import { createSatteriMarkdownProcessor, type SatteriMarkdownProcessorOptions } from '@astrojs/markdown-satteri';
import { escapeHtml, checkMarkdownLinks, renderMarkdownSafe } from './markdown';
import { escapeHtmlInMarkdown } from './storyfile';
import { photoFocusStyle, photoFrameHtml, isStoryImageUrl } from './story-blocks';
import { parsePhotoMarker, galleryMarker, type PhotoPlacement, isMediaMarkerLine, type InlineStoryPhoto } from './story-media';

// Magazine modules (issue #195). Here (not global.css) so the private editor preview gets the same look as the story page.
const MAGAZINE_CSS = '.story-pullquote,.article .story-pullquote{margin:2em 0;padding:20px 0;border-block:3px solid var(--ink,#0B3954);text-align:center;clear:both}.story-pullquote blockquote,.prose .story-pullquote blockquote{margin:0;padding:0;border:0;font-style:normal;color:var(--ink,#0B3954)}.story-pullquote p,.prose .story-pullquote p{margin:0;font-family:var(--serif,Georgia,serif);font-size:1.45em;line-height:1.35;font-weight:600;overflow-wrap:anywhere;text-wrap:balance}.story-pullquote figcaption,.article .story-pullquote figcaption{margin:12px 0 0;font:600 .85rem/1.4 var(--sans,system-ui,sans-serif);color:var(--ink-2,#31566A);overflow-wrap:anywhere}.story-factbox{margin:1.8em 0;padding:18px 20px;background:var(--brand-soft,#E0F5F7);border-top:4px solid var(--ink,#0B3954);color:var(--ink,#0B3954);overflow-wrap:anywhere}.story-factbox>:first-child{margin-top:0}.story-factbox>:last-child,.prose .story-factbox>:last-child{margin-bottom:0}.story-factbox :is(h2,h3,h4,h5,h6),.prose .story-factbox :is(h2,h3){font-size:1.15em;line-height:1.3;margin:0 0 .6em;text-wrap:balance}.story-factbox ul,.prose .story-factbox ul{margin:0;padding-left:1.2em}.story-timeline{margin:1.8em 0;overflow-wrap:anywhere}.story-timeline :is(h2,h3,h4,h5,h6),.prose .story-timeline :is(h2,h3){font-size:1.25em;line-height:1.3;margin:0 0 .8em;text-wrap:balance}.story-timeline ol,.prose .story-timeline ol{list-style:none;margin:0 0 0 6px;padding:0}.story-timeline li,.prose .story-timeline li{position:relative;margin:0;padding:0 0 1.2em 20px;border-left:2px solid var(--ink,#0B3954)}.story-timeline li:last-child,.prose .story-timeline li:last-child{padding-bottom:0}.story-timeline li::before{content:"";position:absolute;left:-6px;top:.45em;width:10px;height:10px;border-radius:50%;background:var(--ink,#0B3954)}.story-timeline p,.prose .story-timeline p{margin:0;white-space:pre-line}.story-timeline .story-timeline-label,.prose .story-timeline .story-timeline-label{font:700 1em/1.45 var(--sans,system-ui,sans-serif);color:var(--ink,#0B3954)}.story-qa{margin:1.8em 0;overflow-wrap:anywhere}.story-qa-pair+.story-qa-pair{margin-top:2em}.story-qa :is(h2,h3,h4,h5,h6),.prose .story-qa :is(h2,h3){font-size:1.1em;line-height:1.35;font-weight:700;margin:0 0 .5em}.story-qa p,.prose .story-qa p{margin:0 0 .8em;white-space:pre-line}.story-qa p:last-child,.prose .story-qa p:last-child{margin-bottom:0}.prose:has([data-placement=left],[data-placement=right]) :is(.story-factbox,.story-timeline,.story-qa){display:flow-root}@media print{.story-pullquote,.story-factbox,.story-timeline li,.story-qa-pair{break-inside:avoid;page-break-inside:avoid}.story-factbox,.story-timeline,.story-qa,.story-pullquote{color:#000}.article .prose .story-factbox{border:1px solid #000;border-top-width:4px}.article .prose .story-pullquote{border-block-color:#000}.article .prose .story-timeline li{border-left-color:#000}.story-timeline li::before{background:#000!important;-webkit-print-color-adjust:exact;print-color-adjust:exact}:is(.story-factbox,.story-timeline,.story-qa) :is(h2,h3,h4,h5,h6){break-after:avoid;page-break-after:avoid}}';
export const INLINE_MEDIA_CSS = '.story-module[data-align=left]{text-align:left}.story-module[data-align=center]{text-align:center}.story-module[data-align=right]{text-align:right}.story-module[data-module-id][data-spacing=compact]{margin-block:12px}.story-module[data-module-id][data-spacing=normal]{margin-block:24px}.story-module[data-module-id][data-spacing=relaxed]{margin-block:40px}.story-section{display:grid;grid-template-columns:minmax(0,1fr);gap:24px;margin-block:24px}.story-section-column{min-width:0}.story-section-column>:first-child{margin-top:0}@media(min-width:768px){.story-section[data-columns="2"]{grid-template-columns:repeat(2,minmax(0,1fr))}}.story-video-player{background:#eef3f3;padding:24px;border-radius:8px;font:15px/1.5 system-ui}.story-video-player iframe{display:block;width:100%;aspect-ratio:16/9;border:0}.story-flyer img{height:auto;aspect-ratio:auto;object-fit:contain}.announcement-details{padding:20px;border:1px solid #cad5d5;border-radius:8px;margin:24px 0}.announcement-actions{display:flex;flex-wrap:wrap;gap:12px}.story-inline-gallery{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:1.4em 0}.story-inline-gallery figure{margin:0;min-width:0}@media(min-width:768px){.story-inline-gallery[data-columns="3"]{grid-template-columns:repeat(3,minmax(0,1fr))}}.story-inline-photo{margin:1.4em 0}.story-inline-photo a{display:block;overflow:hidden;border-radius:8px}.story-inline-photo img{display:block;width:100%;height:auto;aspect-ratio:16/9;object-fit:cover;margin:0}.story-inline-photo .photo-caption,.story-module-image .photo-caption{margin:8px 0 0;font-size:.82rem;line-height:1.4;color:#4a5560;overflow-wrap:anywhere}[data-fit=contain]{position:relative;isolation:isolate;overflow:hidden}[data-fit=contain][data-fit-fill=paper]{background:var(--bg,#F8F7F5)}[data-fit=contain][data-fit-fill=navy]{background:#0B3954}[data-fit=contain][data-fit-fill=blur]{background:#0B3954}[data-fit=contain][data-fit-fill=blur]::before{content:"";position:absolute;inset:-12%;z-index:-1;background:var(--fit-src) center/cover no-repeat;filter:blur(24px) saturate(1.1);pointer-events:none}[data-fit=contain] img{display:block;width:100%!important;height:100%!important;aspect-ratio:auto!important;object-fit:contain!important;object-position:50% 50%!important;scale:none!important;transform:none!important}.story-inline-photo[data-placement],.story-module-image[data-placement]{clear:both}.story-inline-photo[data-placement=wide],.story-module-image[data-placement=wide]{position:relative;left:50%;transform:translateX(-50%);width:min(960px,calc(100vw - 32px));max-width:none}.story-inline-photo[data-placement=full],.story-module-image[data-placement=full]{position:relative;left:50%;transform:translateX(-50%);width:min(1400px,calc(100vw - 32px));max-width:none}.story-inline-photo[data-placement=full] a,.story-module-image[data-placement=full] a{border-radius:0!important}@media(min-width:768px){.story-inline-photo[data-placement=left],.story-module-image[data-placement=left]{float:left;clear:left;width:45%;margin:.3em 1.5em 1em 0}.story-inline-photo[data-placement=right],.story-module-image[data-placement=right]{float:right;clear:right;width:45%;margin:.3em 0 1em 1.5em}}.story-inline-photo:not([data-placement]),.story-inline-gallery,.story-module-image:not([data-placement]){clear:both}.prose h2,.prose h3{clear:both}.prose:has([data-placement=left],[data-placement=right]) :is(ul,ol,blockquote,pre,hr,.story-module-video,.announcement-details){display:flow-root}.prose::after{content:"";display:block;clear:both}html{overflow-x:clip}.story-section-column .story-module-image[data-placement]{position:static;left:auto;transform:none;width:auto;max-width:100%;float:none;clear:none;margin-inline:0}.story-media-warning{padding:12px;border:1px solid #a54b10;background:#fff4df;color:#6b3009}' + MAGAZINE_CSS;
interface MediaState { labels?: { gallery: string; enlarge: string }; photos: InlineStoryPhoto[]; preview: boolean; used: Set<number>; warnings: string[]; flyerIndex?: number; token: RegExp; markers: string[] }

/** The caption under an inline photo: plain text, stored raw and escaped here; never Markdown or HTML; empty = nothing. */
export const captionHtml = (caption?: string): string => { const text = (caption ?? '').trim(); return text ? `<figcaption class="photo-caption">${escapeHtml(text)}</figcaption>` : ''; };

export function renderInlinePhoto(photo: InlineStoryPhoto, preview = false, flyer = false, placement?: PhotoPlacement, labels?: MediaState['labels']): string {
  let allowed = photo.trusted === true || isStoryImageUrl(photo.src) || preview && /^\/api\/admin\/photos\/\d+$/.test(photo.src);
  try { const url = new URL(photo.src); allowed ||= url.protocol === 'https:' && !url.username && !url.password && !/[\s<>"']/.test(photo.src); } catch { /* relative own-story URLs above */ }
  if (!allowed) return '';
  const alt = photo.alt.replace(/&lt;/g, '<');
  return `<figure class="story-inline-photo${flyer ? ' story-flyer' : ''}"${placement ? ` data-placement="${placement}"` : ''}><a href="${escapeHtml(photo.src)}" data-photo${alt.trim() ? '' : ` aria-label="${labels?.enlarge ?? 'Enlarge story photo'}"`}${flyer ? '' : photoFrameHtml(photo, photo.src, '16/9')}><img src="${escapeHtml(photo.src)}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async" style="${flyer ? 'aspect-ratio:auto;object-fit:contain;' : photoFocusStyle(photo) ?? ''}"></a>${captionHtml(photo.caption)}</figure>`;
}

// Parse after escaping, at Markdown AST paragraph boundaries. Code spans/fences,
// links and nested structures remain Markdown, so marker-like examples stay inert.
const mediaPlugin: NonNullable<SatteriMarkdownProcessorOptions['mdastPlugins']>[number] = (compile) => {
  const state = compile.data.astro?.frontmatter.__imcMedia as MediaState | undefined;
  if (!state) return null;
  return {
    name: 'imconnected-inline-photos',
    paragraph(node, ctx) {
      if (ctx.parent(node)?.type !== 'root') return;
      type Child = (typeof node.children)[number];
      const lines: Child[][] = [[]];
      for (const child of node.children) {
        if (child.type !== 'text') { lines.at(-1)!.push(child); continue; }
        child.value.split('\n').forEach((value, index) => { if (index) lines.push([]); if (value) lines.at(-1)!.push({ type: 'text', value }); });
      }
      // Only the per-render placeholders put in by markLiveMarkers() are markers; any other text that happens to read like one (after
      // Markdown decoded an escape or a character reference) stays literal.
      const markerOf = (line: Child[]) => {
        if (!line.every((n) => n.type === 'text')) return null;
        const m = state.token.exec(line.map((n) => n.type === 'text' ? n.value : '').join('').trim());
        return m ? state.markers[Number(m[1])] ?? null : null;
      };
      if (!lines.some((line) => markerOf(line) !== null)) return;
      const replacements: Parameters<typeof ctx.replaceNode>[1][] = [];
      let paragraph: Child[] = [];
      const flush = () => { if (paragraph.some((n) => n.type !== 'text' || n.value.trim())) replacements.push({ type: 'paragraph', children: paragraph }); paragraph = []; };
      for (const line of lines) {
        const value = markerOf(line);
        if (value === null) { if (paragraph.length) paragraph.push({ type: 'text', value: '\n' }); paragraph.push(...line); continue; }
        flush();
        const marker = parsePhotoMarker(value, state.photos.length);
        const index = marker?.index ?? null;
        const photo = index === null ? undefined : state.photos[index];
        const gallery = galleryMarker(value, state.photos.length);
        let html = photo ? renderInlinePhoto(photo, state.preview, index === state.flyerIndex, marker?.placement, state.labels) : '';
        if (gallery) {
          const images = gallery.indices.map((i) => renderInlinePhoto(state.photos[i], state.preview, i === state.flyerIndex, undefined, state.labels));
          if (images.every(Boolean)) html = `<section class="story-inline-gallery" data-columns="${gallery.columns}" aria-label="${state.labels?.gallery ?? 'Story photo gallery'}">${images.join('')}</section>`;
        }
        if (html) { if (gallery) gallery.indices.forEach((i) => state.used.add(i)); else if (index !== null) state.used.add(index); replacements.push({ type: 'html', value: html }); }
        else {
          state.warnings.push(value);
          if (state.preview) replacements.push({ type: 'html', value: `<p class="story-media-warning" role="status">Media marker skipped: ${escapeHtml(value)}. Choose a photo from this story.</p>` });
        }
      }
      flush();
      ctx.replaceNode(node, replacements.flat());
    },
  };
};
// A marker line is live only when it is written exactly as the marker, as its own line of a top-level paragraph: the same rule the
// agent marker check and the revision remap use. Anything that only reads like a marker after Markdown decodes it (a backslash escape
// like \{{photo 1}}, a character reference like &#123;&#123;photo 1}}, or a &#10; that splits a line) stays a literal example
// (AGENTS.md: escaped examples stay inert). The media plugin has no source positions, so the live lines are found here, with
// positions, and swapped for a placeholder built from a random per-render nonce; the plugin accepts only those placeholders.
interface MdNode { type: string; value?: string; children?: MdNode[]; position?: { start: { line: number }; end: { line: number } } }
/** Lines (0-based) that are a whole, text-only line of a top-level paragraph, with that line's text from the source. */
export function paragraphLines(md: string): Map<number, string> {
  const raw = md.split('\n'), out = new Map<number, string>();
  for (const paragraph of (markdownToMdast(md, { position: true }) as MdNode).children ?? []) {
    if (paragraph.type !== 'paragraph' || !paragraph.position) continue;
    const blocked = new Set<number>();
    for (const child of paragraph.children ?? []) {
      if (child.type === 'text' || !child.position) continue;
      for (let line = child.position.start.line - 1; line < child.position.end.line; line++) blocked.add(line);
    }
    for (let line = paragraph.position.start.line - 1; line < paragraph.position.end.line && line < raw.length; line++) {
      if (!blocked.has(line)) out.set(line, raw[line]);
    }
  }
  return out;
}
function markLiveMarkers(md: string, authored: string, nonce: string): { source: string; markers: string[] } {
  const raw = md.split('\n');
  // `authored` is the body as written, line for line with `md` (escapeHtmlInMarkdown only turns < into &lt;).
  const written = authored.replace(/\r\n?/g, '\n').split('\n');
  let live = [...paragraphLines(md).keys()].filter((line) => isMediaMarkerLine(written[line] ?? ''));
  // Swapping a line can change how Markdown reads its paragraph (a malformed marker line holding a `]` can stop pairing with a `[`),
  // so the swapped source is parsed again and any placeholder that is no longer a whole paragraph line is put back as written.
  for (let round = 0; round < 16; round++) {
    const lines = [...raw];
    live.forEach((line, k) => { lines[line] = `IMCMEDIA${nonce}N${k}`; });
    const placed = paragraphLines(lines.join('\n'));
    const failed = new Set(live.filter((line, k) => placed.get(line)?.trim() !== `IMCMEDIA${nonce}N${k}`));
    if (!failed.size) return { source: lines.join('\n'), markers: live.map((line) => written[line].trim()) };
    // Only a malformed marker line (holding a `]`, `*` and so on) can change a parse; a correctly written one has no Markdown-active
    // characters. Put those back first, so a correctly written marker is not lost to a neighbour; else put back every failed line.
    const valid = (line: number) => { const t = written[line].trim(); return parsePhotoMarker(t, Infinity) !== null || galleryMarker(t, Infinity) !== null; };
    const malformed = [...failed].filter((line) => !valid(line));
    const revert = new Set(malformed.length ? malformed : failed);
    live = live.filter((line) => !revert.has(line));
  }
  return { source: md, markers: [] };
}
let processor: ReturnType<typeof createSatteriMarkdownProcessor> | undefined;
export async function renderMediaMarkdown(body: string, photos: InlineStoryPhoto[], preview = false, flyerIndex?: number, labels?: MediaState['labels']): Promise<{ html: string; used: Set<number>; warnings: string[] }> {
  if (!/^\s*\{\{\s*(?:photo|gallery)\b/m.test(body)) return { html: (await renderMarkdownSafe(body)).html, used: new Set(), warnings: [] };
  const renderer = await (processor ??= createSatteriMarkdownProcessor({ mdastPlugins: [mediaPlugin] }));
  const md = escapeHtmlInMarkdown(body);
  const nonce = crypto.randomUUID().replace(/-/g, '');
  const token = new RegExp(`^IMCMEDIA${nonce}N(\\d+)$`);
  const { source, markers } = markLiveMarkers(md, body, nonce);
  let state: MediaState = { labels, photos, preview, flyerIndex, used: new Set(), warnings: [], token, markers };
  let { code } = await renderer.render(source, { frontmatter: { __imcMedia: state } });
  if (code.includes(`IMCMEDIA${nonce}`)) {
    // Should not happen after the re-parse above; never show a placeholder; render the body as written with no live markers.
    state = { labels, photos, preview, flyerIndex, used: new Set(), warnings: [], token, markers: [] };
    ({ code } = await renderer.render(md, { frontmatter: { __imcMedia: state } }));
  }
  // Match the existing Markdown URL guard, including user-authored links/images.
  const { html } = checkMarkdownLinks(code);
  return { html, used: state.used, warnings: state.warnings };
}
