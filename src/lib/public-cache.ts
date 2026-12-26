// In-memory cache of the rendered public pages and feeds (epic #25, step 2). Keyed by normalised path and holding
// the finished HTML, JSON or XML. Bounded two ways: at most MAX_ENTRIES entries (least recently used goes first)
// and each entry expires after TTL_MS as a safety net. invalidateStories() clears everything; the story store's
// write functions call it, so an edited, published or unpublished story shows on the next request.
// No Astro or database imports here: story-store.ts imports this file.
import { kindBySlug } from './family-rules.ts';
import { featureOn, featuresOff, onFeaturesChanged } from './features';
import { addressFree, getSection, onSectionsChanged, sections } from './sections';
import { parseIssueNumber } from './issue-pages';
import { validProfileSlug } from './byline';
import { validPageSlug } from './page-address';
import { languageBySlug } from './languages';
import { onOrganizationChanged, organization } from './organization';

export const MAX_ENTRIES = 300;
export const TTL_MS = 10 * 60 * 1000;
/** One entry above this size is served but never kept (a runaway page can't fill the memory). */
export const MAX_ENTRY_BYTES = 1024 * 1024;

export interface CachedPage { body: string; type: string }
interface Entry extends CachedPage { expires: number }

const cache = new Map<string, Entry>();
let generation = 0;

/** Bumped by every invalidation; a render that started before it must not be stored. */
export const cacheGeneration = () => generation;

/** Forget every cached page and feed. Cheap enough to call on every story write. */
export function invalidateStories(): void {
  generation++;
  cache.clear();
}

export function cacheGet(key: string, now = Date.now()): CachedPage | undefined {
  const e = cache.get(key);
  if (!e) return undefined;
  if (e.expires <= now) { cache.delete(key); return undefined; }
  cache.delete(key); // refresh its place: Map iterates oldest first
  cache.set(key, e);
  return e;
}

export function cacheSet(key: string, page: CachedPage, now = Date.now()): void {
  if (page.body.length > MAX_ENTRY_BYTES) return;
  cache.delete(key);
  cache.set(key, { ...page, expires: now + TTL_MS });
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
}

export const cacheSize = () => cache.size;
onSectionsChanged(invalidateStories);
onOrganizationChanged(invalidateStories);
onFeaturesChanged(invalidateStories);

const PAGE_NUMBER = /^[1-9]\d{0,5}$/;
/** First path segment of the public profile, topic and series pages: /authors/<slug>/, /topics/<slug>/ and so on. */
const PROFILE_PATHS: readonly string[] = ['authors', 'churches', 'topics', 'series'];
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/;

/**
 * The cache key for a public path that the server renders (home, a section, an area, their paged versions
 * /<section>/page/<n> and /<section>/<area>/page/<n>, a story, /stories.json, /rss.xml), or null for any other path. Pure string work: the middleware calls it for every public request.
 * A trailing slash makes no difference; section and area must be real ones, so random URLs never fill the cache.
 */
export function publicCacheKey(pathname: string): string | null {
  const key = cacheKeyFor(pathname);
  // Issues #187 and #255: every server-rendered public page shows section names and the organization's, so notice here
  // when another process changed them.
  if (key) { sections(); organization(); featuresOff(); }
  return key;
}

function cacheKeyFor(pathname: string): string | null {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (path === '/' || path === '/rss.xml' || path === '/stories.json' || path === '/announcements' || path === '/issues' || path === '/churches' || path === '/api/churches' || path === '/style-guide') return path;
  // Issue #264. The news sitemap's two-day window moves with the clock: an entry lasts one TTL at most.
  if (path === '/sitemap.xml' || path === '/news-sitemap.xml' || path === '/robots.txt' || /^\/sitemaps\/[1-9]\d{0,3}\.xml$/.test(path)) return path;
  // /issues/<n> (issue #99): canonical numbers only, so random URLs never fill the cache.
  if (path.startsWith('/issues/')) return path.split('/').length === 3 && parseIssueNumber(path.slice(8)) !== null ? path : null;
  const parts = path.split('/');
  // /language/<code>/ and /language/<code>/page/<n>/ (issue #271), canonical codes only.
  if (parts[1] === 'language' && addressFree('language')) {
    const shape = (parts.length === 3 || (parts.length === 5 && parts[3] === 'page' && PAGE_NUMBER.test(parts[4]))) && !!languageBySlug(parts[2]);
    return shape && featureOn('languages') ? path : null;
  }
  // /groups/, /groups/<key>/ and /groups/<key>/page/<n>/ (issue #268), unless an added section has that address.
  if (parts[1] === 'groups' && addressFree('groups')) {
    const shape = parts.length === 2 || ((parts.length === 3 || (parts.length === 5 && parts[3] === 'page' && PAGE_NUMBER.test(parts[4]))) && validProfileSlug(parts[2]));
    return shape && featureOn('groups') ? path : null;
  }
  // /family-notices/, /family-notices/<kind>/ and their page/<n>/ (issue #270). The form and the photos are never kept.
  if (parts[1] === 'family-notices' && addressFree('family-notices')) {
    const shape = parts.length === 2 || ((parts.length === 3 || (parts.length === 5 && parts[3] === 'page' && PAGE_NUMBER.test(parts[4]))) && kindBySlug(parts[2]) !== undefined)
      || (parts.length === 4 && parts[2] === 'page' && PAGE_NUMBER.test(parts[3]));
    return shape && featureOn('familynotices') ? path : null;
  }
  // /pages/<slug> (issue #189). Only 200 pages are kept, so unknown, unpublished and moved addresses never are.
  if (parts[1] === 'pages') return parts.length === 3 && validPageSlug(parts[2]) ? path : null;
  // /authors/<slug> (issue #184), /churches/<slug> (issue #185), /topics/<slug> and /series/<slug> (issue #190) and their /page/<n>/. Only 200 pages are kept, so hidden or unknown ones never are.
  if (PROFILE_PATHS.includes(parts[1])) return (parts.length === 3 || (parts.length === 5 && parts[3] === 'page' && PAGE_NUMBER.test(parts[4]))) && validProfileSlug(parts[2]) ? path : null;
  if (parts.length === 3 && parts[1] === 'stories') return SLUG.test(parts[2]) ? path : null;
  if (parts.length >= 2 && parts.length <= 5) {
    if (!getSection(parts[1])) return null;
    // /<section>/, /<section>/page/<n>, /<section>/<area>, /<section>/<area>/page/<n> (issue #96); n is a canonical number.
    const pageAt = (i: number) => parts[i] === 'page' && parts.length === i + 2 && PAGE_NUMBER.test(parts[i + 1]);
    if (parts.length === 2) return path;
    if (parts.length === 4 && pageAt(2)) return path;
    if (parts.length === 3 || parts.length === 5) {
      if (parts[2] === 'page' || !getSection(parts[1])?.areas?.some((a) => a.key === parts[2])) return null;
      return parts.length === 3 || pageAt(3) ? path : null;
    }
    return null;
  }
  return null;
}

/** Cache-Control for a rendered page: Cloudflare may keep it a minute and serve it stale for five more. */
export const PUBLIC_CACHE_CONTROL = 'public, max-age=60, stale-while-revalidate=300';

type Rendered = { page: CachedPage } | { response: Response };
const inflight = new Map<string, { gen: number; promise: Promise<Rendered> }>();

/**
 * Serve `key` from the cache, or render it with `render` and keep the result. Concurrent misses for one key share a
 * single render, but only a render that started after the latest invalidation. `render` returns a `response` for
 * anything that is not a plain 200 (never cached or shared); a request that was waiting for such a response, or for
 * a render that threw, renders on its own.
 */
export async function cachedPage(key: string, render: () => Promise<Rendered>): Promise<Rendered & { hit: boolean }> {
  const hit = cacheGet(key);
  if (hit) return { page: hit, hit: true };
  const running = inflight.get(key);
  if (running && running.gen === generation) {
    const shared = await running.promise.catch(() => null);
    if (shared && 'page' in shared) return { ...shared, hit: false };
    return { ...(await render()), hit: false };
  }
  const gen = generation;
  const promise = render().then((r) => {
    if ('page' in r && gen === generation) cacheSet(key, r.page);
    return r;
  });
  const entry = { gen, promise };
  inflight.set(key, entry);
  try {
    return { ...(await promise), hit: false };
  } finally {
    if (inflight.get(key) === entry) inflight.delete(key);
  }
}
