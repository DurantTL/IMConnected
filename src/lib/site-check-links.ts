// Is a link inside our own site a dead end (issue #265)? Pure: no database, no request, nothing fetched. Everything the
// site answers is handed in as `Known`. An address that can't be judged from that is never reported.
import { readPath, neverForwarded, type ReadPath } from './redirect-rules.ts';
import { pageCount } from './pagination.ts';

/** Story and page text shows a photo of an unpublished story (photo-visibility.ts); the menu, header and footer don't count. */
export type LinkFrom = 'text' | 'menu';

export interface Known {
  /** This site's own host names, lower case. A link to any other host is not checked. */
  hosts: ReadonlySet<string>;
  /** A part of the site that is turned off (issue #296). */
  off(path: string): boolean;
  /** Where the site itself moved an address (a retired or merged section), or null. Takes a path with a closing slash. */
  moved(path: string): string | null;
  /** Where a forward sends an address that is not there (issue #263), or null. */
  forward(read: ReadPath, query: string): { location: string; id: number } | null;
  /** First parts of addresses ("authors") whose list could not be read this time: never judged. */
  unread: ReadonlySet<string>;
  /** Live stories by slug, with the file name of a document item's PDF. */
  stories: ReadonlyMap<string, string>;
  sections: ReadonlyMap<string, ReadonlySet<string>>;
  /** Live stories in a section ("news") and in a category of it ("news/umc"). */
  sectionCounts: ReadonlyMap<string, number>;
  /** Addresses of live simple pages, the old ones that redirect to them included. */
  pages: ReadonlySet<string>;
  /** Live stories shown under each visible profile, topic or series, by address. */
  authors: ReadonlyMap<string, number>;
  churches: ReadonlyMap<string, number>;
  topics: ReadonlyMap<string, number>;
  series: ReadonlyMap<string, number>;
  /** Live stories under each conference or group (issue #268), by key; null while there are no such pages. */
  groups: ReadonlyMap<string, number> | null;
  /** Approved family notices (issue #270) by the kind's address; null while there are no such pages. */
  family: ReadonlyMap<string, number> | null;
  /** Live stories in each language, by the language's address (issue #271); null while there are no such pages. */
  languages: ReadonlyMap<string, number> | null;
  /** Old topic addresses that redirect to a topic with a page. */
  mergedTopics: ReadonlySet<string>;
  issues: ReadonlySet<number>;
  /** "<page id>/<file>" of the photos live pages show. */
  pageMedia: ReadonlySet<string>;
  podcast: boolean;
  styleGuide: boolean;
}

type Answer = 'yes' | 'no' | 'unknown';
const yes = (v: unknown): Answer => (v ? 'yes' : 'no');

/** Built pages also answer by their file name, and a story with ".html" after it. */
const FILES = new Set(['/submit/index.html', '/submit/thanks/index.html', '/search/index.html', '/confirm/index.html', '/404.html']);
const FIXED = new Set(['/', '/rss.xml', '/stories.json', '/sitemap.xml', '/news-sitemap.xml', '/robots.txt', '/search', '/confirm', '/submit', '/submit/thanks', '/announcements', '/issues', '/churches', '/favicon.svg']);
/** Never judged: signed-in pages, the APIs, the build's own files. */
const SKIP = new Set(['admin', 'api', '_astro', '.well-known', 'sitemaps', '404']);
const NUMBER = /^[1-9]\d{0,5}$/;

/** Does the site answer this path (decoded, no closing slash)? */
function answers(k: Known, path: string, from: LinkFrom, moves: number): Answer {
  const parts = path.split('/').slice(1);
  const [first, second] = parts;
  if (k.off(path)) return 'no';
  if (SKIP.has(first) || k.unread.has(first)) return 'unknown';
  if (FIXED.has(path) || FILES.has(path)) return 'yes';
  if (path === '/podcast.xml') return yes(k.podcast);
  if (path === '/style-guide') return yes(k.styleGuide);
  if (first === 'stories') return yes(parts.length === 2 && k.stories.has(second));
  if (first === 'pages') return yes(parts.length === 2 && k.pages.has(second));
  if (first === 'page-media') return yes(parts.length === 3 && k.pageMedia.has(`${second}/${parts[2]}`));
  if (first === 'images') {
    if (second !== 'stories') return 'unknown';
    return yes(parts.length === 4 && (from === 'text' || k.stories.has(parts[2])));
  }
  if (first === 'media') {
    if (second === 'issues') return 'unknown';
    if (second === 'podcast') return k.podcast ? 'unknown' : 'no';
    if (second !== 'stories' || parts.length !== 4) return 'no';
    const [, , slug, file] = parts;
    if (file.endsWith('.pdf')) return yes(k.stories.get(slug) === file);
    return yes(k.stories.has(slug) || from === 'text');
  }
  if (first === 'issues') return yes(parts.length === 2 && NUMBER.test(second) && k.issues.has(Number(second)));
  if (first === 'family-notices' && k.family) {
    if (second === 'photo') return 'unknown';
    if (parts.length === 1) return yes(true); // the list says there are none yet (issue #334)
    if (second === 'send') return yes(parts.length === 2);
    const all = [...k.family.values()].reduce((a, b) => a + b, 0);
    if (second === 'page') return yes(parts.length === 3 && NUMBER.test(parts[2]) && Number(parts[2]) <= pageCount(all));
    const count = k.family.get(second) ?? 0;
    if (parts.length === 2) return yes(count);
    return yes(count && parts.length === 4 && parts[2] === 'page' && NUMBER.test(parts[3]) && Number(parts[3]) <= pageCount(count));
  }
  const listed = first === 'authors' ? k.authors : first === 'churches' ? k.churches : first === 'topics' ? k.topics : first === 'series' ? k.series : first === 'groups' ? k.groups : first === 'language' ? k.languages : null;
  if (listed) {
    if (first === 'groups' && parts.length === 1) return yes(listed.size);
    const count = listed.get(second) ?? 0;
    if (first === 'authors' && parts.length === 3 && parts[2] === 'photo') return count ? 'unknown' : 'no';
    if (first === 'topics' && !count && k.mergedTopics.has(second)) return 'yes';
    if (parts.length === 2) return yes(count);
    return yes(count && parts.length === 4 && parts[2] === 'page' && NUMBER.test(parts[3]) && Number(parts[3]) <= pageCount(count));
  }
  // A retired or merged section answers 301 to where it went.
  const to = moves < 1 ? k.moved(`${path}/`) : null;
  if (to) return answers(k, to.replace(/\/$/, ''), from, moves + 1);
  const areas = k.sections.get(first);
  if (!areas) return 'no';
  const paged = (at: number, key: string) => parts.length === at + 2 && parts[at] === 'page' && NUMBER.test(parts[at + 1]) && Number(parts[at + 1]) <= pageCount(k.sectionCounts.get(key) ?? 0);
  if (parts.length === 1 || paged(1, first)) return 'yes';
  if (!areas.has(second)) return 'no';
  return yes(parts.length === 2 || paged(2, `${first}/${second}`));
}

/** An address on this site, or null for one that is not ours or can't be judged. */
function ownPath(k: Known, href: string, base: string): { read: ReadPath; query: string } | null {
  const text = href.trim();
  if (!text || text.startsWith('#') || text.startsWith('?')) return null;
  let url: URL;
  try { url = new URL(text, `https://this-site.invalid${base}`); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.replace(/\.$/, '');
  if (host !== 'this-site.invalid' && !k.hosts.has(host)) return null;
  const read = readPath(url.pathname);
  return read ? { read, query: url.search.slice(1) } : null;
}

/** Does the site answer it as it is typed? A page also answers with ".html" after it. */
function found(k: Known, path: string, from: LinkFrom): Answer {
  const as = answers(k, path, from, 0);
  return as === 'no' && /[^/]\.html$/.test(path) ? answers(k, path.slice(0, -5), from, 0) : as;
}

/** The address a forward is looked up for: the site moves one in a retired section first, so a forward of the old one is never used. */
function stoppedAt(k: Known, read: ReadPath): ReadPath {
  return readPath(k.moved(`${read.path}/`) ?? '') ?? read;
}

/** What can be done about a dead address: the forward it already has (to change), or else the address one would work for. */
export function repair(k: Known, path: string): { forward?: number; from?: string } {
  const read = readPath(path);
  if (!read) return {};
  const at = stoppedAt(k, read);
  if (neverForwarded(at.key)) return {};
  const has = k.forward(at, '');
  return has ? { forward: has.id } : { from: at.path };
}

/** The path a reader is stopped at when `href`, on the page at `base`, leads nowhere; '' when it is fine or can't be told. */
export function deadEnd(k: Known, href: string, base = '/', from: LinkFrom = 'text'): string {
  const own = ownPath(k, href, base);
  if (!own || found(k, own.read.path, from) !== 'no') return '';
  // A forward is only looked at for what would be "not found", and answers one hop.
  const at = stoppedAt(k, own.read);
  const forward = neverForwarded(at.key) ? null : k.forward(at, own.query);
  if (forward === null) return own.read.path;
  const target = ownPath(k, forward.location, '/');
  return target && found(k, target.read.path, from) === 'no' ? own.read.path : '';
}
