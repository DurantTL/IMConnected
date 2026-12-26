// The XML of the sitemaps (issue #264): escaping and the protocol's limits. Pure and import-free.

export const SITEMAP_LIMITS = { urls: 50_000, bytes: 50 * 1024 * 1024 };

export interface SitemapUrl { loc: string; lastmod?: number }

/** Characters XML 1.0 forbids are dropped (one would break the whole file), then the five are escaped. */
export const xmlText = (v: string): string =>
  v
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

const HEAD = '<?xml version="1.0" encoding="UTF-8"?>';
const NS = 'http://www.sitemaps.org/schemas/sitemap/0.9';
const stamp = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const bytes = (text: string) => new TextEncoder().encode(text).length;

export const urlEntry = (u: SitemapUrl): string => `  <url><loc>${xmlText(u.loc)}</loc>${u.lastmod ? `<lastmod>${stamp(u.lastmod)}</lastmod>` : ''}</url>`;
export const urlSet = (entries: string[]): string => [HEAD, `<urlset xmlns="${NS}">`, ...entries, '</urlset>', ''].join('\n');
export const sitemapIndex = (locs: string[]): string => [HEAD, `<sitemapindex xmlns="${NS}">`, ...locs.map((loc) => `  <sitemap><loc>${xmlText(loc)}</loc></sitemap>`), '</sitemapindex>', ''].join('\n');

/** The entries in as few files as the limits allow. Always at least one (possibly empty) part. */
export function splitEntries(entries: string[], limits = SITEMAP_LIMITS): string[][] {
  const parts: string[][] = [[]];
  let size = bytes(urlSet([]));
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

export interface NewsEntry { loc: string; title: string; published: number }
export function newsSet(publication: string, language: string, entries: NewsEntry[]): string {
  return [
    HEAD,
    `<urlset xmlns="${NS}" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">`,
    ...entries.map((e) => `  <url><loc>${xmlText(e.loc)}</loc><news:news><news:publication><news:name>${xmlText(publication)}</news:name><news:language>${xmlText(language)}</news:language></news:publication><news:publication_date>${stamp(e.published)}</news:publication_date><news:title>${xmlText(e.title)}</news:title></news:news></url>`),
    '</urlset>',
    '',
  ].join('\n');
}
