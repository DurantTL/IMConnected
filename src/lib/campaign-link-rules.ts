// Campaign links (issue #280): what a link may be. Pure (only the visitor-number rules), so a test and the form's script
// can load it.
import { cleanTag, cleanTags, PATH_MAX, readPagePath, TAG_MAX } from './audience-rules.ts';

export const LINK_MAX = 500;
export const NAME_MAX = 120;
export const PER_PAGE = 50;

/** Where a link is used. It becomes the link's utm_source and utm_medium. */
export const PLACES = [
  { key: 'poster', label: 'Poster', source: 'poster', medium: 'print' },
  { key: 'bulletin', label: 'Bulletin', source: 'bulletin', medium: 'print' },
  { key: 'email', label: 'Email', source: 'email', medium: 'email' },
  { key: 'social', label: 'Social media', source: 'social', medium: 'social' },
  { key: 'other', label: 'Somewhere else', source: 'link', medium: 'other' },
] as const;
export type Place = (typeof PLACES)[number];
export const readPlace = (v: unknown): Place | null => PLACES.find((p) => p.key === v) ?? null;

export const cleanName = (v: unknown): string => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The campaign tag made from a name: small letters and numbers with dashes. */
export const slugTag = (name: string): string =>
  name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, TAG_MAX).replace(/-+$/, '');

export const daysOff = (n: number): string => `${n === 1 ? 'One of these days was' : `${n} of these days were`} not counted, because counting was off.`;
/** Said where a code can be printed. */
export const GONE = 'The page this link opens is not on the site now, so its code leads to “page not found”. Put the page back before you print or share it.';

/** The next tag to try after one that is taken: winter-2, then winter-3. */
export const tagWith = (tag: string, n: number): string => `${tag.slice(0, TAG_MAX - String(n).length - 1).replace(/[._-]+$/, '')}-${n}`;

/** Why this tag can't be used, or null. A tag that passes is stored by the counter exactly as written. */
export function tagProblem(place: Place, tag: string): string | null {
  if (!tag) return 'Give the link a campaign tag, with letters or numbers.';
  if (tag.length > TAG_MAX) return `The campaign tag can be ${TAG_MAX} characters at most.`;
  if (!/^[a-z0-9._-]+$/.test(tag)) return 'The campaign tag may only have small letters a to z, numbers, dots, dashes and underscores. No spaces or capitals.';
  const [s, m, c] = cleanTags(place.source, place.medium, tag);
  if (cleanTag(tag) !== tag || s !== place.source || m !== place.medium || c !== tag) {
    return 'This campaign tag looks like a telephone number, a long number or an email address. Visits with such a tag are not counted, so choose different words.';
  }
  return null;
}

/**
 * The path of a page of this site from what someone pasted, or null. Only this site's own addresses: a path, or a whole
 * address on one of `own` (host names without "www."). What follows "?" or "#" is left out.
 */
export function readSiteAddress(v: unknown, own: ReadonlySet<string>): string | null {
  let text = String(v ?? '').trim();
  if (!text || text.length > 2000 || /[\s\\]/.test(text) || text.startsWith('//')) return null;
  if (!text.startsWith('/')) {
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
    let url: URL;
    try { url = new URL(text); } catch { return null; }
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
    if (!own.has(url.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, ''))) return null;
    text = url.pathname;
  }
  text = text.split(/[?#]/)[0];
  return text.length > PATH_MAX ? null : readPagePath(text);
}

/** The address of a page as readers have it: with its closing slash. */
export const pageAddress = (path: string): string => (path === '/' ? '/' : `${path}/`);

/** The finished link. A plain address of the page with the three campaign words: nothing redirects. */
export function linkAddress(base: string, path: string, source: string, medium: string, campaign: string): string {
  const q = new URLSearchParams({ utm_source: source, utm_medium: medium, utm_campaign: campaign });
  return `${base}${pageAddress(path)}?${q}`;
}
/** Short enough to type from paper: the host and the page, without the campaign words. */
export const shortAddress = (base: string, path: string): string => `${base.replace(/^https?:\/\/(www\.)?/, '')}${path === '/' ? '' : path}`;

/**
 * The arrivals of one link as they are said. Small numbers are not given (SMALL_CAMPAIGN), none included: if "none" had
 * words of its own, "Fewer than 3" would say that a link made for one person was opened.
 */
export const arrivalsWords = (n: number, small: number): string => (n < small ? `Fewer than ${small}` : n.toLocaleString('en-US'));
