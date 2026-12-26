// What the sitemaps list (issue #264): only what the public pages show. Everything comes from the same reads those pages
// use (live stories of types that are on, visible profiles with stories, live simple pages), and an address whose feature
// is off is left out, so a sitemap never names a page that answers 404.
import { familyPagesOn, familySettings, publicCounts } from './family-notices';
import { KINDS, KIND_INFO } from './family-rules';
import { getDb } from './db';
import { groupPagesOn } from './groups';
import { languagePagesOn } from './language-route';
import { languagePath } from './languages';
import { languagesOn, mainLanguage } from './translations';
import { sitePathOff } from './features';
import { getPublicStories, StoriesUnavailable } from './public-stories';
import { sections } from './sections';
import { belongsToSection } from './site';
import { groupByIssue, issueHref } from './issue-pages';
import { organization } from './organization';
import { cacheGeneration, TTL_MS } from './public-cache';
import { conferenceDay } from './event-spotlight';
import type { PublicStory } from './stories';
import { urlEntry, splitEntries, urlSet, sitemapIndex, newsSet, type SitemapUrl, type NewsEntry } from './sitemap-xml';

/** When each live story last changed and first went live. */
function stamps(): Map<string, { updated: number; first: number | null }> {
  const rows = getDb().prepare("SELECT slug, updated_at, first_live_at FROM stories WHERE status = 'live' AND draft = 0").all() as { slug: string; updated_at: number; first_live_at: number | null }[];
  return new Map(rows.map((r) => [String(r.slug), { updated: Number(r.updated_at), first: r.first_live_at === null ? null : Number(r.first_live_at) }]));
}

function addresses(stories: PublicStory[]): { path: string; lastmod?: number; alternates?: { code: string; path: string }[] }[] {
  const times = stamps();
  const changed = (list: PublicStory[]) => list.reduce((max, s) => Math.max(max, times.get(s.id)?.updated ?? 0), 0) || undefined;
  const out: ReturnType<typeof addresses> = [];
  const add = (path: string, lastmod?: number, alternates?: { code: string; path: string }[]) => { if (!sitePathOff(path)) out.push({ path, lastmod, alternates }); };

  add('/', changed(stories));
  for (const section of sections()) {
    const members = stories.filter((s) => belongsToSection(s.data, section.key));
    add(`/${section.key}/`, changed(members));
    for (const area of section.areas ?? []) {
      if (area.hidden) continue;
      add(`/${section.key}/${area.key}/`, changed(members.filter((s) => s.data.section === section.key && s.data.area === area.key)));
    }
  }
  add('/submit/');
  const notices = stories.filter((s) => s.data.announcement);
  if (notices.length) add('/announcements/', changed(notices));
  // Issue #271: each version names all of them, itself included, and the first as the one for everyone else (as its page does).
  for (const s of stories) {
    const versions = s.data.translations?.map((v) => ({ code: v.code, path: `/stories/${v.slug}/` }));
    add(`/stories/${s.id}/`, changed([s]), versions && [...versions, { code: 'x-default', path: versions[0].path }]);
  }

  const pages = getDb().prepare('SELECT live_slug, published_at FROM pages WHERE live = 1 ORDER BY live_slug').all() as { live_slug: string; published_at: number | null }[];
  for (const p of pages) add(`/pages/${p.live_slug}/`, p.published_at === null ? undefined : Number(p.published_at));

  const grouped = (kind: string, slugsOf: (s: PublicStory) => (string | undefined)[]) => {
    const found = new Map<string, PublicStory[]>();
    for (const s of stories) for (const slug of slugsOf(s)) if (slug) { const list = found.get(slug); if (list) list.push(s); else found.set(slug, [s]); }
    for (const [slug, list] of [...found].sort((a, b) => a[0].localeCompare(b[0]))) add(`/${kind}/${slug}/`, changed(list));
    return found.size;
  };
  grouped('authors', (s) => [s.data.authorPage]);
  const churches = stories.filter((s) => s.data.churchPage);
  if (churches.length) add('/churches/', changed(churches));
  grouped('churches', (s) => [s.data.churchPage]);
  // Issue #268: the group pages and their list.
  if (groupPagesOn()) {
    const tagged = stories.filter((s) => s.data.group);
    if (tagged.length) add('/groups/', changed(tagged));
    grouped('groups', (s) => [s.data.group?.key]);
  }
  // Issue #270: listed only when an administrator has let search engines in (the pages say noindex otherwise).
  if (familyPagesOn() && familySettings().index) {
    const counts = publicCounts();
    if (counts.size) add('/family-notices/');
    for (const kind of KINDS) if (counts.get(kind)) add(`/family-notices/${KIND_INFO[kind].slug}/`);
  }
  // Issue #271: a page for each language with a live story.
  if (languagePagesOn()) {
    const main = mainLanguage();
    const spoken = new Map<string, PublicStory[]>();
    for (const s of stories) { const code = s.data.lang ?? main, list = spoken.get(code); if (list) list.push(s); else spoken.set(code, [s]); }
    for (const [code, list] of [...spoken].sort((a, b) => a[0].localeCompare(b[0]))) add(languagePath(code), changed(list));
  }
  grouped('topics', (s) => (s.data.topics ?? []).map((t) => t.slug));
  grouped('series', (s) => [s.data.series?.slug]);
  const issues = groupByIssue(stories, true);
  if (issues.length) add('/issues/', changed(issues.flatMap((i) => i.stories)));
  for (const issue of issues) add(issueHref(issue.number), changed(issue.stories));
  return out;
}

let built: { generation: number; until: number; base: string; files: Promise<string[]> } | undefined;

/**
 * The sitemap's files, ready to send. A large site's list is far over the page cache's limit for one entry and takes a
 * moment to build, so one copy is kept here for every address that needs it (the index, each part and an unknown part),
 * until something on the site changes or it is as old as a cached page may be. Requests that arrive together share it.
 */
export function sitemapFiles(base: URL, now = Date.now()): Promise<string[]> {
  if (built && built.generation === cacheGeneration() && built.until > now && built.base === base.href) return built.files;
  const files = sitemapParts(base).then((parts) => parts.map((part) => urlSet(part)));
  const mine = (built = { generation: cacheGeneration(), until: now + TTL_MS, base: base.href, files });
  files.catch(() => { if (built === mine) built = undefined; }); // an unreadable database is asked again next time
  return files;
}

/** Throws StoriesUnavailable rather than list less than the site shows. */
async function sitemapParts(base: URL): Promise<string[][]> {
  const stories = await getPublicStories();
  try {
    const list: SitemapUrl[] = addresses(stories).map((a) => ({ loc: new URL(a.path, base).href, lastmod: a.lastmod, ...(a.alternates ? { alternates: a.alternates.map((v) => ({ code: v.code, loc: new URL(v.path, base).href })) } : {}) }));
    return splitEntries(list.map(urlEntry));
  } catch (err) {
    throw new StoriesUnavailable(err);
  }
}

/** /sitemap.xml: the list itself, or an index of /sitemaps/<n>.xml when it does not fit in one file. */
export async function sitemapXml(base: URL): Promise<string> {
  const files = await sitemapFiles(base);
  return files.length === 1 ? files[0] : sitemapIndex(files.map((_, i) => new URL(`/sitemaps/${i + 1}.xml`, base).href));
}

export const NEWS_HOURS = 48;
/** A story first put on the site today but dated long ago is not news (imports and back-filled stories). */
const NEWS_DATE_DAYS = 3;
const NEWS_MAX = 1000;

/** Google News wants the two kinds of Chinese by place; every other language is its ordinary code. */
const newsLanguage = (code: string): string => ({ 'zh-Hans': 'zh-cn', 'zh-Hant': 'zh-tw' })[code] ?? code;

/** Stories first published in the last 48 hours. Announcements, events and live stream pages are notices, not articles. */
export async function newsSitemapXml(base: URL, now = Date.now()): Promise<string> {
  const stories = await getPublicStories();
  try {
    const times = stamps();
    const earliest = conferenceDay(new Date(now - NEWS_DATE_DAYS * 86_400_000));
    const spoken = languagesOn() ? mainLanguage() : undefined;
    const entries: NewsEntry[] = stories
      .filter((s) => !s.data.announcement && s.data.contentType !== 'live' && s.data.date.toISOString().slice(0, 10) >= earliest)
      .flatMap((s) => {
        const first = times.get(s.id)?.first;
        return first && first <= now && now - first < NEWS_HOURS * 3_600_000 && !sitePathOff(`/stories/${s.id}/`) ? [{ loc: new URL(`/stories/${s.id}/`, base).href, title: s.data.title, published: first, ...(spoken ? { language: newsLanguage(s.data.lang ?? spoken) } : {}) }] : [];
      })
      .sort((a, b) => b.published - a.published)
      .slice(0, NEWS_MAX);
    return newsSet(organization().name, 'en', entries);
  } catch (err) {
    throw new StoriesUnavailable(err);
  }
}

export const xmlResponse = (body: string): Response => new Response(body, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
export const siteBase = (site: URL | undefined): URL => site ?? new URL('https://stories.imadventist.org');
