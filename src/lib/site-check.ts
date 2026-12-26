// Site check (issue #265): what on the live site is worth fixing. Read only: it writes nothing and fetches nothing, and
// no file is read (sizes are the ones stored). One scan of the whole site is made in small batches, kept in memory until
// something on the site changes (cacheGeneration()) or for a minute, and shared by requests that arrive together. What
// each person is shown is filtered from it with their own rights, so nothing they can't fix is listed or counted.
import { familyPagesOn, publicCounts } from './family-notices';
import { KIND_INFO } from './family-rules';
import { languageSlug } from './languages';
import { languagePagesOn } from './language-route';
import { languagesOn, mainLanguage } from './translations';
import { languageLinks } from './public-languages';
import { groupPagesOn, listGroups } from './groups';
import { getDb } from './db';
import { cacheGeneration } from './public-cache';
import { featureOn, hiddenKindSql, sitePathOff } from './features';
import { sections, movedSectionPath, readAdditionalSections } from './sections';
import { belongsToSection } from './site';
import { zoneDay } from './organization';
import { findForward, forwardsRevision } from './redirect-store';
import { sameByline } from './byline';
import { publicLinks } from './authors';
import { publicChurchLinks } from './churches';
import { listTags } from './topics';
import { tagIds } from './topic-rules';
import { readContent } from './pages';
import { readStoredStoryBlocks, walkStoryBlocks, type StoryBlock } from './story-blocks';
import { parseAnnouncement } from './announcement';
import { renderMarkdownSafe } from './markdown';
import { readNavigation } from './navigation-store';
import { readPublicChrome } from './chrome-store';
import { withoutDeadLinks, chromeWithoutDeadLinks } from './page-links';
import { readGuide } from './style-guide-store';
import { siteUrl } from './draft-http';
import { getBackupStatus } from './backup';
import { can, storyCan, type Actor } from './permissions';
import { deadEnd, repair, type Known, type LinkFrom } from './site-check-links';

export const LARGE_PHOTO = 3 * 1024 * 1024;
export const PER_PAGE = 50;
const KEEP_MS = 60_000;
const BATCH = 250;
/** Dead links listed for one story or page. */
const MAX_DEAD = 20;

export const CHECKS = [
  { key: 'alt', title: 'Photos with no description' },
  { key: 'author', title: 'Stories with no author' },
  { key: 'event', title: 'Past events still featured' },
  { key: 'links', title: 'Broken links' },
  { key: 'large', title: 'Large photos' },
  { key: 'backups', title: 'Backups' },
] as const;
export type CheckKey = (typeof CHECKS)[number]['key'];

/** Where a problem is, which also decides who can fix it. */
type Place =
  | { type: 'story'; slug: string; section: string; group: string; createdBy: number | null }
  | { type: 'page'; id: number }
  | { type: 'menu' }
  | { type: 'chrome' };
interface Problem { check: Exclude<CheckKey, 'backups'>; at: Place; title: string; note: string; /** a dead address */ path?: string; /** the forward it already has, to a dead address */ forwarded?: number; /** the address a forward would work for */ from?: string }
type Scan = { problems: Problem[]; /** what could not be read this time */ failed: Set<CheckKey> }

/** Which part could not be read, for the server's log: never what a story says. */
const note = (what: string, err: unknown) => console.error(`[site-check] ${what} could not be read: ${err instanceof Error ? err.message.slice(0, 200) : 'unknown error'}`);
const breathe = () => new Promise<void>((done) => setImmediate(done));
const count = <K>(map: Map<K, number>, key: K) => map.set(key, (map.get(key) ?? 0) + 1);

/** A story's links, kept by row version: only what changed is read again. */
let linksKept = new Map<number, { rev: number; links: string[] }>();

function ownHosts(): Set<string> {
  try { return new Set([new URL(siteUrl()).hostname.replace(/\.$/, '')]); } catch { return new Set(); }
}

/** The addresses of the links a piece of Markdown shows, as the site renders it. */
async function markdownLinks(text: string, hosts: ReadonlySet<string>): Promise<string[]> {
  // Most text has no link at all, and a link to our own pages needs one of these.
  if (!text.includes('](') && !text.includes(']:') && ![...hosts].some((h) => text.toLowerCase().includes(h))) return [];
  const { html } = await renderMarkdownSafe(text);
  const out: string[] = [];
  for (const [tag] of html.matchAll(/<a\b[^>]*>/g)) {
    const href = /\shref="([^"]*)"/.exec(tag)?.[1];
    if (href) out.push(href.replace(/&#x26;|&#38;|&amp;/gi, '&'));
  }
  return out;
}

/** Text as readers get it: the modules when there are any, else the body. */
async function contentLinks(blocks: readonly StoryBlock[] | null, body: string, hosts: ReadonlySet<string>): Promise<string[]> {
  if (!blocks?.length) return markdownLinks(body, hosts);
  const out: string[] = [];
  for (const b of walkStoryBlocks(blocks)) {
    if (b.type === 'text' || b.type === 'quote') out.push(...await markdownLinks(b.text ?? '', hosts));
    else if (b.type === 'button' && b.url) out.push(b.url);
  }
  return out;
}

interface Row {
  id: number; rev: number; slug: string; title: string; section: string; group_key: string; language: string; area: string | null; additional_sections: string; extra_sections: string;
  author: string; author_id: number | null; church: string | null; church_id: number | null; topics: string; series_id: number | null;
  issue: number | null; featured: number; image_alt: string | null; photo_alts: string; body: string; story_blocks: string | null;
  announcement: string | null; document: string | null;
}
interface Photo { story_id: number; position: number; url: string | null; alt: string; bytes: number | null }

const jsonText = (value: string | null, key: string): string => {
  try { const v = (JSON.parse(value ?? 'null') as Record<string, unknown> | null)?.[key]; return typeof v === 'string' ? v : ''; }
  catch { return ''; }
};
const list = (value: string): unknown[] => { try { const v = JSON.parse(value); return Array.isArray(v) ? v : []; } catch { return []; } };

/** A photo of this story with nothing that says what is in it. */
function undescribed(s: Row, photos: Photo[], blocks: StoryBlock[] | null): number {
  let n = 0;
  for (const p of photos) {
    // Publishing puts the title on a lead photo that has no description; words of its own count.
    if (p.alt.trim() && !(p.position === 0 && p.alt.trim() === s.title.trim())) continue;
    const shown = (p.position === 0 ? s.image_alt ?? '' : String(list(s.photo_alts)[p.position - 1] ?? '')).trim();
    if (shown && shown !== s.title.trim()) continue;
    // An image module may describe the photo where it shows it (publishing copies the title there too).
    if (blocks && walkStoryBlocks(blocks).some((b) => [b, ...(b.photos ?? [])].some((x) => x.photoIndex === p.position && !!x.alt?.trim() && !(p.position === 0 && x.alt.trim() === s.title.trim())))) continue;
    n++;
  }
  return n;
}

export async function scan(now = Date.now()): Promise<Scan> {
  const db = getDb();
  const today = zoneDay(now);
  const hosts = ownHosts();
  const problems: Problem[] = [];
  // One part that can't be read must not take the rest away, and is never shown as "nothing to fix".
  const failed = new Set<CheckKey>();
  const unread = new Set<string>();
  const part = <T>(checks: CheckKey[], read: () => T, otherwise: T, address?: string): T => {
    try { return read(); } catch (err) { note(checks.join(), err); for (const c of checks) failed.add(c); if (address) unread.add(address); return otherwise; }
  };
  const found: { at: Place; title: string; base: string; from: LinkFrom; links: string[]; label?: string }[] = [];

  const stories = new Map<string, string>(), sectionCounts = new Map<string, number>(), issues = new Set<number>();
  const defs = sections();
  const profiles = { authors: part(['links'], publicLinks, new Map() as ReturnType<typeof publicLinks>, 'authors'), churches: part(['links'], publicChurchLinks, new Map() as ReturnType<typeof publicChurchLinks>, 'churches') };
  const shown = { authors: new Map<string, number>(), churches: new Map<string, number>() };
  const groupCounts = new Map<string, number>(), languageCounts = new Map<string, number>();
  const main = mainLanguage();
  // Issue #271: a list shows a story once however many languages it has, so its versions fill one place, not several.
  const versions = languagesOn() ? languageLinks().bySlug : null, counted = new Set<string>();
  const countOnce = <K,>(map: Map<K, number>, list: string, key: K, slug: string) => {
    const set = versions?.get(slug)?.set;
    if (set) { const seen = `${list} ${String(key)} ${set}`; if (counted.has(seen)) return; counted.add(seen); }
    count(map, key);
  };
  const tagCounts = { topic: new Map<number, number>(), series: new Map<number, number>() };
  const creators = new Map((db.prepare("SELECT slug, created_by FROM drafts WHERE source = 'editor' AND slug IS NOT NULL").all() as { slug: string; created_by: number | null }[]).map((r) => [r.slug, r.created_by]));
  const knownIssues = part(['links'], () => new Set((db.prepare('SELECT number FROM newsletter_issues').all() as { number: number }[]).map((r) => Number(r.number))), new Set<number>(), 'issues');
  // `+` keeps the walk on the id: by the status index every batch would sort all the stories again.
  const readStories = db.prepare(`SELECT id, rev, slug, title, section, group_key, language, area, additional_sections, extra_sections, author, author_id, church, church_id, topics, series_id,
      newsletter_issue AS issue, featured, image_alt, photo_alts, body, story_blocks, announcement, document
    FROM stories WHERE id > ? AND +status = 'live' AND +draft = 0${hiddenKindSql()} ORDER BY id LIMIT ${BATCH}`);
  const readPhotos = part(['alt', 'large'], () => db.prepare('SELECT story_id, position, url, alt, bytes FROM story_photos WHERE story_id BETWEEN ? AND ? ORDER BY story_id, position'), null);
  const links = new Map<number, { rev: number; links: string[] }>();

  for (let after = 0; ;) {
    const rows = readStories.all(after) as unknown as Row[];
    if (!rows.length) break;
    const photos = new Map<number, Photo[]>();
    for (const p of (readPhotos ? part(['alt', 'large'], () => readPhotos.all(rows[0].id, rows[rows.length - 1].id), []) : []) as unknown as Photo[]) (photos.get(p.story_id) ?? photos.set(p.story_id, []).get(p.story_id)!).push(p);
    after = rows[rows.length - 1].id;
    let from = performance.now();
    for (const s of rows) {
      languageCounts.set(languageSlug(s.language || main), (languageCounts.get(languageSlug(s.language || main)) ?? 0) + 1);
      if (s.group_key) countOnce(groupCounts, 'group', s.group_key, s.slug);
      const at: Place = { type: 'story', slug: s.slug, section: s.section, group: s.group_key, createdBy: creators.get(s.slug) ?? null };
      const add = (check: Problem['check'], note: string) => problems.push({ check, at, title: s.title, note });
      const kind = jsonText(s.announcement, 'kind');
      const notice = kind === 'announcement' || kind === 'event';
      const blocks = s.story_blocks && s.story_blocks !== '[]' ? readStoredStoryBlocks(s.story_blocks) : null;

      stories.set(s.slug, jsonText(s.document, 'file'));
      const data = { section: s.section, additionalSections: readAdditionalSections(s.additional_sections, s.extra_sections, s.section) };
      for (const def of defs) if (belongsToSection(data, def.key)) countOnce(sectionCounts, 'section', def.key, s.slug);
      if (s.area) countOnce(sectionCounts, 'section', `${s.section}/${s.area}`, s.slug);
      const author = s.author_id ? profiles.authors.get(Number(s.author_id)) : undefined;
      if (author && sameByline(s.author, author.names)) countOnce(shown.authors, 'author', author.slug, s.slug);
      const church = s.church_id ? profiles.churches.get(Number(s.church_id)) : undefined;
      if (church && sameByline(s.church ?? '', church.names)) countOnce(shown.churches, 'church', church.slug, s.slug);
      if (s.topics !== '[]') for (const id of tagIds(s.topics)) countOnce(tagCounts.topic, 'topic', id, s.slug);
      if (s.series_id) countOnce(tagCounts.series, 'series', Number(s.series_id), s.slug);
      if (s.issue !== null && knownIssues.has(Number(s.issue))) issues.add(Number(s.issue));

      const mine = photos.get(s.id) ?? [];
      const silent = undescribed(s, mine, blocks);
      if (silent) add('alt', silent === 1 ? 'A photo has no description' : `${silent} photos have no description`);
      const largest = mine.reduce((max, p) => Math.max(max, p.bytes ?? 0), 0);
      if (largest > LARGE_PHOTO) add('large', `A photo is ${(largest / 1024 / 1024).toFixed(1)} MB, which is slow on a phone`);
      if (!notice && !s.author.trim()) add('author', 'No author named');
      const eventDate = kind === 'event' ? jsonText(s.announcement, 'eventDate') : '';
      if (s.featured === 1 && /^\d{4}-\d{2}-\d{2}$/.test(eventDate) && eventDate < today) add('event', 'This event is over and still featured');

      let kept = linksKept.get(s.id);
      if (!kept || kept.rev !== s.rev) {
        const out = await contentLinks(blocks, s.body, hosts);
        if (notice) try { out.push(...(parseAnnouncement(s.announcement)?.links ?? []).map((l) => l.url)); } catch { /* unreadable: the page shows none */ }
        kept = { rev: s.rev, links: out };
      }
      links.set(s.id, kept);
      if (kept.links.length) found.push({ at, title: s.title, base: `/stories/${s.slug}/`, from: 'text', links: kept.links });
      if (performance.now() - from > 25) { await breathe(); from = performance.now(); }
    }
    await breathe();
  }
  linksKept = links;

  try { await deadLinks(); } catch (err) { note('links', err); failed.add('links'); }
  return { problems: problems.reverse(), failed }; // the newest stories first

  async function deadLinks() {
    // Simple pages (issue #189): their live copy, and the old addresses that redirect to them.
    const pageSlugs = new Set((db.prepare('SELECT live_slug AS slug FROM pages WHERE live = 1 UNION SELECT s.slug FROM page_slugs s JOIN pages p ON p.id = s.page_id WHERE p.live = 1').all() as { slug: string }[]).map((r) => r.slug));
    const pageMedia = new Set<string>();
    for (const r of db.prepare('SELECT id, live_slug, live_content FROM pages WHERE live = 1').all() as { id: number; live_slug: string; live_content: string }[]) {
      const content = readContent(r.live_content);
      for (const p of content.photos) pageMedia.add(`${r.id}/${p.sha}.${p.ext}`);
      found.push({ at: { type: 'page', id: Number(r.id) }, title: content.title, base: `/pages/${r.live_slug}/`, from: 'text', links: await contentLinks(content.blocks, content.body, hosts) });
      await breathe();
    }

    // The menu, header and footer as readers get them: links to pages that are not live are already left out.
    for (const item of withoutDeadLinks(readNavigation().items.filter((i) => i.visible))) found.push({ at: { type: 'menu' }, title: 'Website menu', base: '/', from: 'menu', links: [item.href], label: item.label });
    const chrome = chromeWithoutDeadLinks(readPublicChrome());
    const chromeLinks = [chrome.header.topLine?.link, chrome.footer.statement.button, ...(chrome.footer.involved?.links ?? [])];
    for (const link of chromeLinks) if (link) found.push({ at: { type: 'chrome' }, title: 'Header and footer', base: '/', from: 'menu', links: [link.url], label: link.label });

    const byAddress = (kind: 'topic' | 'series') => new Map(listTags(kind).filter((t) => !t.hidden).flatMap((t): [string, number][] => (tagCounts[kind].get(t.id) ? [[t.slug, tagCounts[kind].get(t.id)!]] : [])));
    const topics = byAddress('topic');
    const merged = db.prepare("SELECT p.slug, t.slug AS target FROM profile_slugs p JOIN topics t ON t.id = p.profile_id WHERE p.kind = 'topic' AND p.slug <> t.slug").all() as { slug: string; target: string }[];
    const forwards = !!db.prepare('SELECT 1 FROM redirects LIMIT 1').get();
    const guide = readGuide();
    const listed = groupPagesOn() ? new Set(listGroups().map((g) => g.key)) : null;
    const known: Known = {
      hosts, unread, stories, sectionCounts, issues, pages: pageSlugs, pageMedia, topics, series: byAddress('series'),
      family: familyPagesOn() ? new Map([...publicCounts()].map(([kind, n]) => [KIND_INFO[kind].slug, n])) : null,
      authors: shown.authors, churches: shown.churches, groups: listed && new Map([...groupCounts].filter(([key]) => listed.has(key))), languages: languagePagesOn() ? languageCounts : null,
      mergedTopics: new Set(merged.filter((m) => topics.has(m.target)).map((m) => m.slug)),
      sections: new Map(defs.map((d) => [d.key, new Set((d.areas ?? []).map((a) => a.key))])),
      off: sitePathOff, moved: movedSectionPath,
      forward: (read, query) => (forwards ? findForward(read, query) : null),
      podcast: featureOn('podcastfeed'), styleGuide: guide.on && !!guide.publicLink,
    };

    let from = performance.now();
    for (const source of found) {
      const dead = new Set<string>();
      for (const href of source.links) {
        const path = deadEnd(known, href, source.base, source.from);
        if (path) dead.add(path);
        if (performance.now() - from > 25) { await breathe(); from = performance.now(); }
      }
      [...dead].slice(0, MAX_DEAD).forEach((path, i) => {
        const { forward: forwarded, from } = repair(known, path);
        const more = i === MAX_DEAD - 1 && dead.size > MAX_DEAD ? `. ${(dead.size - MAX_DEAD).toLocaleString('en-US')} more like it are not listed` : '';
        const where = forwarded ? `${path}, which is forwarded to an address that is not there` : `${path}, which goes nowhere`;
        problems.push({ check: 'links', at: source.at, title: source.title, path, forwarded, from, note: `${source.label ? `“${source.label}” links` : 'Links'} to ${where}${more}` });
      });
    }
  }
}

let built: { key: string; until: number; problems: Promise<Scan> } | undefined;

/** The whole site's list, made at most once for requests that arrive together. */
function problemsNow(now = Date.now()): Promise<Scan> {
  // Forwards change without clearing the readers' pages, so they are watched by their own number.
  const key = `${cacheGeneration()} ${forwardsRevision()} ${zoneDay(now)}`;
  if (built && built.key === key && built.until > now) return built.problems;
  const problems = scan(now);
  // `until` counts from the start: a change made while the scan ran also moves the key.
  const mine = (built = { key, until: now + KEEP_MS, problems });
  problems.then((r) => { if (r.failed.size && built === mine) built = undefined; }, () => { if (built === mine) built = undefined; });
  return problems;
}

export interface Item { title: string; note: string; slug?: string; href?: string; action: string; forward?: string; forwarded?: number; path?: string }
export interface Result { key: CheckKey; title: string; total: number; page: number; pages: number; items: Item[]; /** it could not be checked, or not all of it */ failed: boolean }

/** What this person can fix, kind by kind. `page` is the page asked for of each kind. */
export async function siteCheck(actor: Actor, page: (key: CheckKey) => number): Promise<Result[]> {
  const { problems: all, failed } = await problemsNow()
    .catch((err): Scan => { note('the site', err); return { problems: [], failed: new Set(CHECKS.map((c) => c.key)) }; });
  let backupsFailed = false;
  const story = storyCan(actor);
  const may = { page: can(actor, 'page.manage'), menu: can(actor, 'navigation.manage'), chrome: can(actor, 'chrome.manage') };
  const forwarding = can(actor, 'redirects.manage');
  const mine = new Map<CheckKey, Problem[]>(CHECKS.map((c) => [c.key, []]));
  for (const p of all) {
    const allowed = p.at.type === 'story' ? story('story.edit', p.at) && (p.check !== 'event' || story('story.feature', p.at)) : may[p.at.type];
    if (allowed) mine.get(p.check)!.push(p);
  }
  const item = (p: Problem): Item => ({
    title: p.title, note: p.note, action: 'Open',
    ...(p.at.type === 'story' ? { slug: p.at.slug } : { href: p.at.type === 'page' ? `/admin/pages/${p.at.id}` : p.at.type === 'menu' ? '/admin/navigation' : '/admin/header-footer' }),
    ...(forwarding && p.forwarded ? { forwarded: p.forwarded, path: p.path } : forwarding && p.from ? { forward: p.from } : {}),
  });
  const backups: Item[] = [];
  if (can(actor, 'backups.manage')) {
    // The same two states the Backups screen warns about.
    try {
      const status = getBackupStatus();
      const note = !status.configured ? 'No daily copy is being kept' : status.overdue ? 'No successful backup in the last 48 hours' : '';
      if (note) backups.push({ title: 'Backups', note, href: '/admin/backups', action: status.configured ? 'Open' : 'Set up' });
    } catch (err) { note('backups', err); backupsFailed = true; }
  }
  return CHECKS.filter((c) => c.key !== 'backups' || can(actor, 'backups.manage')).map((c) => {
    const rows = c.key === 'backups' ? null : mine.get(c.key)!;
    const total = rows ? rows.length : backups.length;
    const pages = Math.max(1, Math.ceil(total / PER_PAGE));
    const at = Math.min(Math.max(1, page(c.key)), pages);
    return { key: c.key, title: c.title, total, page: at, pages, failed: c.key === 'backups' ? backupsFailed : failed.has(c.key), items: rows ? rows.slice((at - 1) * PER_PAGE, at * PER_PAGE).map(item) : backups };
  });
}
