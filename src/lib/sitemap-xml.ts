// The XML of the sitemaps (issue #264): escaping and the protocol's limits. Pure and import-free.

export const SITEMAP_LIMITS = { urls: 50_000, bytes: 50 * 1024 * 1024 };

export interface SitemapUrl { loc: string; lastmod?: number; /** The same story in other languages, this one included (issue #271). */ alternates?: { code: string; loc: string }[] }

/** Characters XML 1.0 forbids are dropped (one would break the whole file), then the five are escaped. */
export const xmlText = (v: string): string =>
  v
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

const HEAD = '<?xml version="1.0" encoding="UTF-8"?>';
const NS = 'http://www.sitemaps.org/schemas/sitemap/0.9';
const stamp = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const bytes = (text: string) => new TextEncoder().encode(text).length;

export const urlEntry = (u: SitemapUrl): string => `  <url><loc>${xmlText(u.loc)}</loc>${u.lastmod ? `<lastmod>${stamp(u.lastmod)}</lastmod>` : ''}${(u.alternates ?? []).map((a) => `<xhtml:link rel="alternate" hreflang="${xmlText(a.code)}" href="${xmlText(a.loc)}"/>`).join('')}</url>`;
const XHTML = ' xmlns:xhtml="http://www.w3.org/1999/xhtml"';
export const urlSet = (entries: string[], alternates = entries.some((e) => e.includes('<xhtml:link'))): string => [HEAD, `<urlset xmlns="${NS}"${alternates ? XHTML : ''}>`, ...entries, '</urlset>', ''].join('\n');
export const sitemapIndex = (locs: string[]): string => [HEAD, `<sitemapindex xmlns="${NS}">`, ...locs.map((loc) => `  <sitemap><loc>${xmlText(loc)}</loc></sitemap>`), '</sitemapindex>', ''].join('\n');

/** The entries in as few files as the limits allow. Always at least one (possibly empty) part. */
export function splitEntries(entries: string[], limits = SITEMAP_LIMITS): string[][] {
  const parts: string[][] = [[]];
  // The namespace line is counted whether or not this part turns out to need it.
  let size = bytes(urlSet([], entries.some((e) => e.includes('<xhtml:link'))));
  const empty = size;
  for (const entry of entries) {
    const add = bytes(entry) + 1;
    let part = parts[parts.length - 1];
    if (part.length && (part.length >= limits.urls || size + add > limits.bytes)) {
      parts.push((part = []));
      size = empty;
    }
    part.push(entry);
    size += add;
  }
  return parts;
}

export interface NewsEntry { loc: string; title: string; published: number; language?: string }
export function newsSet(publication: string, language: string, entries: NewsEntry[]): string {
  return [
    HEAD,
    `<urlset xmlns="${NS}" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">`,
    ...entries.map((e) => `  <url><loc>${xmlText(e.loc)}</loc><news:news><news:publication><news:name>${xmlText(publication)}</news:name><news:language>${xmlText(e.language ?? language)}</news:language></news:publication><news:publication_date>${stamp(e.published)}</news:publication_date><news:title>${xmlText(e.title)}</news:title></news:news></url>`),
    '</urlset>',
    '',
  ].join('\n');
}
