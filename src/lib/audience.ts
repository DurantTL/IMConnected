// Visitor numbers (issue #279): the only reader and writer of the audience tables. Counts are added up in memory and
// written together every so often and when the server stops, so a page view never waits for the database. Nothing about
// who looked is kept anywhere: there is no address, browser, cookie or time in any of it.
import { getDb } from './db';
import { featureOn, sitePathOff } from './features';
import { getSection, movedSectionPath } from './sections';
import { mergedInto } from './topics';
import { findPublicPage } from './pages';
import { findForward } from './redirect-store';
import { readPath } from './redirect-rules';
import { kindBySlug } from './family-rules';
import { familyPagesOn, publicCounts } from './family-notices';
import { languageBySlug } from './languages';
import { languagePagesOn } from './language-route';
import { mainLanguage } from './translations';
import { groupPagesOn } from './groups';
import { getPublicStories } from './public-stories';
import type { PublicStory } from './stories';
import { readGuide } from './style-guide-store';
import { markScrub, scrubPending, scrubWithRetry } from './db-scrub';
import { viewingNow } from './view-context';
import { zoneDay } from './organization';
import { audit } from './auth/audit';
import { forgetFigures } from './search-console';
import { tx } from './drafts';
import {
  addDays, CAMPAIGNS_A_DAY, cleanHost, cleanTags, DEFAULT_MONTHS, HOSTS_A_DAY, KEEP_MONTHS, keptFrom, readPagePath,
  SMALL_CAMPAIGN, SOURCE_GROUPS, SOURCE_LABEL, sourceGroup, type SourceGroup,
} from './audience-rules';

// ---------- is it a page of this site? ----------
const FIXED = new Set(['/', '/search', '/submit', '/submit/thanks', '/announcements', '/churches', '/issues']);

/** What the live stories give a page to: a profile, church, topic or series with no live story has none. */
interface Shown { stories: Set<string>; authors: Set<string>; churches: Set<string>; topics: Set<string>; series: Set<string>; groups: Set<string>; issues: Set<string>; languages: Set<string> }
// Worked out once for each list of stories: the list is kept in memory and replaced when anything on the site changes.
const shownBy = new WeakMap<PublicStory[], Shown>();
async function shown(): Promise<Shown> {
  const stories = await getPublicStories();
  let out = shownBy.get(stories);
  if (!out) {
    const main = mainLanguage();
    const of = (pick: (d: PublicStory['data']) => (string | number | undefined)[]) => new Set(stories.flatMap((s) => pick(s.data)).flatMap((v) => (v === undefined ? [] : [String(v)])));
    out = {
      stories: new Set(stories.map((s) => s.id)), authors: of((d) => [d.authorPage]), churches: of((d) => [d.churchPage]),
      topics: of((d) => (d.topics ?? []).map((t) => t.slug)), series: of((d) => [d.series?.slug]), groups: of((d) => [d.group?.key]),
      issues: of((d) => [d.newsletterIssue?.number]), languages: of((d) => [d.lang ?? main]),
    };
    shownBy.set(stories, out);
  }
  return out;
}

/** Is this a page of this site that a visitor can open now? Only those are counted. */
export async function exists(path: string): Promise<boolean> {
  if (sitePathOff(path)) return false;
  if (FIXED.has(path)) return true;
  const [, first, second, ...rest] = path.split('/');
  const section = getSection(first);
  if (section) return !rest.length && (second === undefined || !!section.areas?.some((a) => a.key === second));
  if (rest.length) return false;
  if (first === 'family-notices') {
    if (!familyPagesOn()) return false;
    if (second === 'send') return true;
    const kind = second === undefined ? undefined : kindBySlug(second);
    return second === undefined ? publicCounts().size > 0 : !!kind && (publicCounts().get(kind) ?? 0) > 0;
  }
  if (first === 'style-guide' && second === undefined) { const guide = readGuide(); return guide.on && guide.publicLink; }
  if (first === 'pages') return second !== undefined && !!getDb().prepare('SELECT 1 FROM pages WHERE live_slug = ? AND live = 1').get(second);
  const live = await shown();
  if (first === 'groups') return groupPagesOn() && (second === undefined ? live.groups.size > 0 : live.groups.has(second));
  if (second === undefined) return false;
  if (first === 'language') return languagePagesOn() && live.languages.has(languageBySlug(second)?.code ?? '');
  const list = ({ stories: live.stories, authors: live.authors, churches: live.churches, topics: live.topics, series: live.series, issues: live.issues } as Record<string, Set<string>>);
  return Object.hasOwn(list, first) && list[first].has(second);
}

// ---------- counting, in memory ----------
/** The most different rows waiting to be written; past it new ones are left out until the next write. */
const WAITING_MAX = 5000;
const pages = new Map<string, number>();
const sources = new Map<string, number>();
const campaigns = new Map<string, number>();
const SEP = '\t';
let timer: ReturnType<typeof setInterval> | undefined;
let complained = false;

const flushMs = (): number => {
  const n = Number(process.env.AUDIENCE_FLUSH_MS);
  return Number.isFinite(n) && n >= 50 ? n : 30_000;
};

/**
 * The three words of every campaign link that is not deleted (500 at most, issue #280). They have room of their own
 * beside the day's limit. Read once and kept until a link is made or deleted, or the totals are written.
 */
let linkWords: Set<string> | null = null;
export const forgetLinkWords = (): void => { linkWords = null; };
const knownLinks = (): Set<string> => (linkWords ??= new Set((getDb().prepare('SELECT source, medium, campaign FROM audience_links WHERE deleted_at IS NULL').all() as unknown as { source: string; medium: string; campaign: string }[]).map((l) => [l.source, l.medium, l.campaign].join(SEP))));

/** Add one to a row; a new row past `most` of its day goes to `over` instead. Rows in `free` don't count toward it. */
function add(map: Map<string, number>, key: string, most = WAITING_MAX, day = '', over = '', free?: ReadonlySet<string>): void {
  if (!map.has(key) && day) {
    let sameDay = 0;
    for (const k of map.keys()) if (k.startsWith(day + SEP) && !free?.has(k.slice(day.length + 1))) sameDay++;
    if (sameDay >= most) key = over;
  }
  if (!map.has(key) && map.size >= WAITING_MAX) return;
  map.set(key, (map.get(key) ?? 0) + 1);
}

function start(): void {
  if (timer) return;
  timer = setInterval(flush, flushMs());
  timer.unref?.();
  // A stop (a new image, a restart) writes what is waiting first, then ends the way it would have.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      flush();
      if (!process.listenerCount(signal)) process.kill(process.pid, signal);
    });
  }
  process.on('exit', () => { flush(); });
}

export interface Hit {
  /** The page's path, as the browser has it. */
  page: unknown;
  /** The other site's host name; '' for none. Undefined when this is not an arrival. */
  referrer?: unknown;
  source?: unknown;
  medium?: unknown;
  campaign?: unknown;
  /** This site's own host names, so moving between our pages is not an arrival. */
  own: ReadonlySet<string>;
}

/** Count one page view. Anything not recognised is left out without a word. */
export async function record(hit: Hit): Promise<boolean> {
  const path = readPagePath(hit.page);
  if (!path || !(await exists(path))) return false;
  start();
  const day = zoneDay();
  add(pages, day + SEP + path);
  if (typeof hit.referrer !== 'string') return true;
  if (!hit.own.has(bare(hit.referrer))) {
    const host = hit.referrer === '' ? '' : cleanHost(hit.referrer) ?? 'other';
    add(sources, day + SEP + host, HOSTS_A_DAY, day, day + SEP + 'other');
  }
  const tags = cleanTags(hit.source, hit.medium, hit.campaign);
  if (tags.some(Boolean)) {
    const known = knownLinks(), key = [day, ...tags].join(SEP);
    if (known.has(tags.join(SEP))) add(campaigns, key);
    else add(campaigns, key, CAMPAIGNS_A_DAY, day, [day, 'other', '', ''].join(SEP), known);
  }
  return true;
}

export function forgetWaiting(): void {
  pages.clear();
  sources.clear();
  campaigns.clear();
}

let prunedOn = '';
/** Write without ever holding the server up for another writer: a busy database is an error here, and tried again later. */
function quickly(work: () => void): void {
  const db = getDb();
  const before = (db.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout;
  db.exec('PRAGMA busy_timeout = 50;');
  try { work(); } finally { db.exec(`PRAGMA busy_timeout = ${Number(before) || 0};`); }
}

// ---------- the days counting was on ----------
let markedDay = '';
/** Note that the server is counting today. Once a day; what is already noted costs nothing. */
function markToday(): void {
  const day = zoneDay();
  if (day === markedDay) return;
  quickly(() => { getDb().prepare('INSERT INTO audience_days (day) VALUES (?) ON CONFLICT(day) DO NOTHING').run(day); });
  markedDay = day;
}
let marks: ReturnType<typeof setInterval> | undefined;
/** Look every few minutes whether counting is on (audience-start.ts), so a day without a reader is noted as well. */
export function ensureDayMarks(): void {
  if (marks) return;
  const n = Number(process.env.AUDIENCE_DAY_MS);
  marks = setInterval(() => {
    try {
      if (featureOn('visitors')) markToday();
    } catch { /* busy or not readable now: the next look does it */ }
  }, Number.isFinite(n) && n >= 50 ? n : 5 * 60_000);
  marks.unref?.();
}

/** Write what is waiting, in one transaction. A database busy with something else is tried again next time. */
export function flush(): void {
  if (!pages.size && !sources.size && !campaigns.size) return;
  // Turned off since: what was not yet written is not kept.
  if (!featureOn('visitors')) return forgetWaiting();
  try {
    const db = getDb();
    quickly(() => {
      tx(() => {
        // Every day in these counts was one of counting, whatever the timer saw.
        const mark = db.prepare('INSERT INTO audience_days (day) VALUES (?) ON CONFLICT(day) DO NOTHING');
        for (const day of new Set([...pages.keys()].map((key) => key.split(SEP)[0]))) mark.run(day);
        const page = db.prepare('INSERT INTO audience_pages (day, path, views) VALUES (?, ?, ?) ON CONFLICT(day, path) DO UPDATE SET views = views + excluded.views');
        for (const [key, n] of pages) page.run(...(key.split(SEP) as [string, string]), n);
        // The day's limits are judged against what is stored, so a restart can't raise them.
        const source = db.prepare('INSERT INTO audience_sources (day, host, views) VALUES (?, ?, ?) ON CONFLICT(day, host) DO UPDATE SET views = views + excluded.views');
        const hasSource = db.prepare('SELECT 1 FROM audience_sources WHERE day = ? AND host = ?');
        const countSources = db.prepare("SELECT COUNT(*) n FROM audience_sources WHERE day = ? AND host NOT IN ('', 'other')");
        for (const [key, n] of sources) {
          let [day, host] = key.split(SEP);
          if (host && host !== 'other' && !hasSource.get(day, host) && Number((countSources.get(day) as { n: number }).n) >= HOSTS_A_DAY) host = 'other';
          source.run(day, host, n);
        }
        const campaign = db.prepare('INSERT INTO audience_campaigns (day, source, medium, campaign, views) VALUES (?, ?, ?, ?, ?) ON CONFLICT(day, source, medium, campaign) DO UPDATE SET views = views + excluded.views');
        const hasCampaign = db.prepare('SELECT 1 FROM audience_campaigns WHERE day = ? AND source = ? AND medium = ? AND campaign = ?');
        const isLink = 'SELECT 1 FROM audience_links l WHERE l.source = c.source AND l.medium = c.medium AND l.campaign = c.campaign AND l.deleted_at IS NULL';
        const countCampaigns = db.prepare(`SELECT COUNT(*) n FROM audience_campaigns c WHERE day = ? AND NOT EXISTS (${isLink})`);
        forgetLinkWords();
        const known = knownLinks();
        for (const [key, n] of campaigns) {
          let [day, s, m, c] = key.split(SEP);
          if (!known.has([s, m, c].join(SEP)) && !hasCampaign.get(day, s, m, c) && Number((countCampaigns.get(day) as { n: number }).n) >= CAMPAIGNS_A_DAY) [s, m, c] = ['other', '', ''];
          campaign.run(day, s, m, c, n);
        }
      });
      forgetWaiting();
      complained = false;
      // Old totals also go on a site nobody signs in to for weeks.
      if (prunedOn !== zoneDay()) { tx(() => pruneAudience()); prunedOn = zoneDay(); }
    });
  } catch (err) {
    if (!complained) console.error('[audience] could not write the totals:', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
    complained = true;
  }
}

// ---------- keeping, settings and deleting ----------
export function audienceSettings(): { months: number; version: number; changedAt: number | null; changedBy: string | null } {
  const row = getDb().prepare('SELECT s.months, s.version, s.updated_at, s.updated_by, u.name FROM audience_settings s LEFT JOIN users u ON u.id = s.updated_by WHERE s.id = 1').get() as
    { months: number; version: number; updated_at: number; updated_by: number | null; name: string | null } | undefined;
  const months = row && (KEEP_MONTHS as readonly number[]).includes(row.months) ? row.months : DEFAULT_MONTHS;
  return { months, version: row?.version ?? 0, changedAt: row?.updated_at ?? null, changedBy: row ? row.name || 'Someone who no longer has an account' : null };
}

const TOTALS = ['audience_pages', 'audience_sources', 'audience_campaigns'] as const;

/** Remove totals older than the time they are kept. Runs with the daily cleanup, on or off. */
export function pruneAudience(): number {
  const cutoff = keptFrom(zoneDay(), audienceSettings().months);
  // The days themselves stay noted (they hold no number), so the screen can tell "kept from" and "counting started".
  getDb().prepare('INSERT INTO audience_days (day, kept) SELECT DISTINCT day, 0 FROM audience_pages WHERE day < ? ON CONFLICT(day) DO UPDATE SET kept = 0').run(cutoff);
  getDb().prepare('UPDATE audience_days SET kept = 0 WHERE day < ? AND kept <> 0').run(cutoff);
  let removed = 0;
  for (const table of TOTALS) removed += Number(getDb().prepare(`DELETE FROM ${table} WHERE day < ?`).run(cutoff).changes);
  return removed;
}

export type SettingsSave = 'saved' | 'unchanged' | 'conflict' | 'invalid';
export function saveAudienceSettings(months: number, expected: number, userId: number, ip: string): SettingsSave {
  if (!(KEEP_MONTHS as readonly number[]).includes(months) || !Number.isSafeInteger(expected) || expected < 0) return 'invalid';
  let removed = 0;
  const result = tx((): SettingsSave => {
    const now = audienceSettings();
    if (now.version !== expected) return 'conflict';
    if (now.months === months) return 'unchanged';
    getDb().prepare('INSERT INTO audience_settings (id, months, version, updated_by, updated_at) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET months = excluded.months, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
      .run(months, expected + 1, userId, Date.now());
    audit('audience.settings', { userId, target: 'site:audience', detail: { version: expected + 1, changed: ['months'] }, ip });
    removed = pruneAudience();
    if (removed) markScrub('audience_scrub_pending');
    return 'saved';
  });
  if (removed) scrubWithRetry();
  return result;
}

/**
 * Remove every number, also from the write-ahead log, and the words from Google search kept here (issue #281). What was counted before this moment and not yet written goes with
 * it, but only once the deletion is certain; nothing else runs in between, so a view reported later is a new number.
 */
export function deleteAllNumbers(userId: number, ip: string): void {
  tx(() => {
    for (const table of [...TOTALS, 'audience_days']) getDb().exec(`DELETE FROM ${table}`);
    forgetFigures();
    audit('audience.delete_all', { userId, target: 'site:audience', ip });
    markScrub('audience_scrub_pending');
  });
  forgetWaiting();
  markedDay = '';
  scrubWithRetry();
}

/** Are removed numbers still in the database files, because something else is reading them? Tries once more. */
export const audienceScrubPending = (): boolean => scrubPending(['audience_scrub_pending']) && !scrubWithRetry();

// ---------- reading ----------
/** null = everything; otherwise only the stories of these sections and groups (permissions.audienceReach). */
export type Reach = null | { sections: string[]; groups: string[] };

/** SQL over a column named `path` for the pages `reach` may see: all of them, or their own stories. */
export function seen(reach: Reach): { sql: string; args: string[] } {
  if (!reach) return { sql: '1', args: [] };
  const where: string[] = [], args: string[] = [];
  const list = (column: string, values: string[]) => { if (values.length) { where.push(`${column} IN (${values.map(() => '?').join(',')})`); args.push(...values); } };
  list('section', reach.sections);
  list('group_key', reach.groups);
  if (!where.length) return { sql: '0', args: [] };
  return { sql: `(path LIKE '/stories/%' AND substr(path, 10) IN (SELECT slug FROM stories WHERE ${where.join(' OR ')}))`, args };
}

export interface PageRow {
  path: string; title: string; href: string | null; views: number;
  /** Views on the days that are compared, and on the same days of the period before (Compared). */
  now: number; before: number;
  /** Where an address that is not there any more leads now. */
  opens?: Opens;
}
/** A page by its name and its address. */
export interface Opens { title: string; href: string }
export interface Named { title: string; href: string | null; opens?: Opens }
/** May the person reading open the list something is managed in? Then its name is shown also while it is hidden. */
export type May = (action: 'author.manage' | 'church.manage' | 'topic.manage' | 'groups.manage' | 'page.manage') => boolean;
const OTHER_PAGES: Record<string, string> = {
  '/': 'Home page', '/search': 'Search', '/submit': 'Send us a story', '/submit/thanks': 'Thank you, after sending a story', '/announcements': 'Announcements', '/issues': 'Newsletter issues',
  '/style-guide': 'Style guide', '/churches': 'Churches and schools', '/groups': 'Groups', '/family-notices': 'Family notices', '/family-notices/send': 'Send a family notice',
};

/**
 * The name of a page and, while it is there to open, its address. The name of something hidden, or that has no page now,
 * is only for people who manage it: anyone else gets the address that was counted.
 */
function named(path: string, live: Shown, may: May): { title: string; href: string | null } {
  const [, first, second] = path.split('/');
  const address = path === '/' ? '/' : `${path}/`;
  if (OTHER_PAGES[path]) return { title: OTHER_PAGES[path], href: address };
  const section = getSection(first);
  if (section) return { title: second ? `${section.label}: ${section.areas?.find((a) => a.key === second)?.label ?? second}` : section.label, href: address };
  const from = (sql: string, on: boolean, action?: Parameters<May>[0], label = '') => {
    const row = on || !action || may(action) ? (getDb().prepare(sql).get(second) as { name: string } | undefined) : undefined;
    return row ? { title: `${label}${row.name}`, href: on ? address : null } : { title: address, href: null };
  };
  if (first === 'stories') return from('SELECT title AS name FROM stories WHERE slug = ?', live.stories.has(second));
  if (first === 'pages') {
    const on = !!getDb().prepare('SELECT 1 FROM pages WHERE live_slug = ? AND live = 1').get(second);
    return from("SELECT COALESCE(CASE WHEN json_valid(COALESCE(live_content, content)) THEN json_extract(COALESCE(live_content, content), '$.title') END, slug) AS name FROM pages WHERE live_slug = ?", on, 'page.manage');
  }
  if (first === 'authors') return from('SELECT name FROM authors WHERE slug = ?', live.authors.has(second), 'author.manage', 'Author: ');
  if (first === 'churches') return from('SELECT name FROM churches WHERE slug = ?', live.churches.has(second), 'church.manage');
  if (first === 'topics') return from('SELECT name FROM topics WHERE slug = ?', live.topics.has(second), 'topic.manage', 'Topic: ');
  if (first === 'series') return from('SELECT name FROM series WHERE slug = ?', live.series.has(second), 'topic.manage', 'Series: ');
  if (first === 'groups') return from('SELECT name FROM site_groups WHERE key = ?', groupPagesOn() && live.groups.has(second), 'groups.manage');
  if (first === 'issues') return { title: `Issue ${second}`, href: live.issues.has(second) ? address : null };
  if (first === 'language') return { title: `Stories in ${languageBySlug(second)?.english ?? second}`, href: address };
  if (first === 'family-notices') return { title: `Family notices: ${second.replace(/-/g, ' ')}`, href: address };
  return { title: address, href: null };
}

/** An address the site or a forward sends elsewhere: the page it opens in the end, or null when that is none. */
async function whereTo(path: string, live: Shown, may: May): Promise<Opens | null> {
  let at = path;
  for (let hop = 0; hop < 4; hop++) {
    const [, first, second, ...rest] = at.split('/');
    let next: string | null = null;
    // In the order the site answers: its own moves, then a forward of an address that would not be found.
    if (!sitePathOff(at)) {
      next = movedSectionPath(`${at}/`);
      if (!next && first === 'pages' && second && !rest.length) { const found = findPublicPage(second); if (found?.kind === 'redirect') next = `/pages/${found.slug}/`; }
      if (!next && first === 'topics' && second && !rest.length) { const topic = mergedInto(second); if (topic && live.topics.has(topic.slug)) next = `/topics/${topic.slug}/`; }
    }
    if (!next) {
      const read = readPath(at);
      next = read ? findForward(read, '')?.location ?? null : null;
      if (!next) return null;
      if (!next.startsWith('/')) return { title: next, href: next };
    }
    const to = readPagePath(next.split(/[?#]/)[0]);
    if (!to || to === at) return null;
    if (await exists(to)) { const page = named(to, live, may); return { title: page.title, href: page.href ?? next }; }
    at = to;
  }
  return null;
}

/** The name of a page, and its address or else where that leads now. */
async function described(path: string, live: Shown, may: May): Promise<Named> {
  const page = named(path, live, may);
  // A page that is there but gone from the site (a switched off feature, a deleted section) has no address to open.
  if (page.href && !sitePathOff(path)) return page;
  const opens = await whereTo(path, live, may);
  return { title: page.title, href: null, ...(opens ? { opens } : {}) };
}

/** The most read pages between two days, with their views on the compared days. `limit` 0 = all of them. */
async function topPages(from: string, to: string, days: Compared, reach: Reach, storiesOnly: boolean, limit: number, live: Shown, may: May): Promise<PageRow[]> {
  const s = seen(reach);
  const only = storiesOnly ? " AND path LIKE '/stories/%'" : '';
  const oldest = days.before[0] ?? from;
  // `n`, not `views`: SQLite would read that name in HAVING as the column of one row.
  const rows = getDb().prepare(`SELECT path, SUM(CASE WHEN day >= ? THEN views ELSE 0 END) AS n, SUM(CASE WHEN day IN (SELECT value FROM json_each(?)) THEN views ELSE 0 END) AS now, SUM(CASE WHEN day IN (SELECT value FROM json_each(?)) THEN views ELSE 0 END) AS before
    FROM audience_pages WHERE day >= ? AND day <= ? AND ${s.sql}${only} GROUP BY path HAVING n > 0 ORDER BY n DESC, path${limit ? ` LIMIT ${Math.floor(limit)}` : ''}`)
    .all(from, JSON.stringify(days.now), JSON.stringify(days.before), oldest, to, ...s.args) as unknown as { path: string; n: number; now: number; before: number }[];
  const out: PageRow[] = [];
  for (const r of rows) out.push({ path: r.path, views: Number(r.n), now: Number(r.now), before: Number(r.before), ...await described(r.path, live, may) });
  return out;
}

export interface CampaignRow {
  source: string; medium: string; campaign: string; views: number;
  /** The first day of these arrivals. */
  first: string;
}
/** Arrivals by campaign tags between two days, both included (issue #280 builds its links on these). Every one: a screen that names them leaves out the small ones, as report() does. */
export function campaignTotals(from: string, to: string): CampaignRow[] {
  return (getDb().prepare('SELECT source, medium, campaign, SUM(views) AS views, MIN(day) AS first FROM audience_campaigns WHERE day >= ? AND day <= ? GROUP BY source, medium, campaign ORDER BY views DESC, source, medium, campaign')
    .all(from, to) as unknown as CampaignRow[]).map((r) => ({ source: r.source, medium: r.medium, campaign: r.campaign, views: Number(r.views), first: r.first }));
}

/**
 * The arrivals of each campaign link (issue #280) in the last `length` days: the totals with its three words, from the
 * day the link was made. A link with none is not in the answer.
 */
export function linkArrivals(length: number): Map<number, number> {
  if (!viewingNow()) flush();
  const to = zoneDay(), from = addDays(to, 1 - length);
  return new Map((getDb().prepare(`SELECT l.id, SUM(c.views) AS views FROM audience_links l
    JOIN audience_campaigns c ON c.source = l.source AND c.medium = l.medium AND c.campaign = l.campaign AND c.day >= l.since
    WHERE l.deleted_at IS NULL AND c.day >= ? AND c.day <= ? GROUP BY l.id`).all(from, to) as unknown as { id: number; views: number }[]).map((r) => [Number(r.id), Number(r.views)]));
}

/** Were visits with these three words ever counted, written or still waiting? */
export function hasArrivals(source: string, medium: string, campaign: string): boolean {
  const words = SEP + [source, medium, campaign].join(SEP);
  return [...campaigns.keys()].some((key) => key.endsWith(words))
    || !!getDb().prepare('SELECT 1 FROM audience_campaigns WHERE source = ? AND medium = ? AND campaign = ?').get(source, medium, campaign);
}

/** Each day of counting up to `to`, and whether its numbers are still here. */
const countedDays = (to: string): Map<string, boolean> =>
  new Map((getDb().prepare('SELECT day, MAX(kept) AS kept FROM (SELECT day, kept FROM audience_days UNION ALL SELECT DISTINCT day, 1 FROM audience_pages) WHERE day <= ? GROUP BY day ORDER BY day').all(to) as unknown as { day: string; kept: number }[]).map((r) => [r.day, Number(r.kept) === 1]));

/** What the arrivals of a link in a period can cover. */
export interface Cover {
  /** The first day that counts: the link's own, or the first one numbers are still kept of when that is later. */
  from: string;
  /** It is the later one: earlier arrivals may have been removed. */
  later: boolean;
  /** Days of the period, from then on, that counting was off. */
  off: number;
}
/** What the last `length` days cover, for a link made on a day ('' = for all of them together). */
export function linkCover(length: number): (made: string) => Cover {
  const to = zoneDay(), start = addDays(to, 1 - length), counted = countedDays(to);
  // These screens are only there while counting is on, so today is counted, also when nothing else is left.
  counted.set(to, true);
  const first = [...counted].find(([, kept]) => kept)![0];
  return (made) => {
    const from = made > first ? made : first;
    let off = 0;
    for (let day = from > start ? from : start; day <= to; day = addDays(day, 1)) if (!counted.get(day)) off++;
    return { from, later: from !== made, off };
  };
}

/** The names of pages, as the Audience screen shows them, for other screens of numbers. */
export async function namePages(paths: string[], may: May): Promise<Map<string, Named>> {
  const live = await shown(), out = new Map<string, Named>();
  for (const path of new Set(paths)) out.set(path, await described(path, live, may));
  return out;
}

export interface SourceRow { group: SourceGroup; label: string; views: number }
export interface HostRow { host: string; group: SourceGroup; views: number }
function sourceTotals(from: string, to: string): { groups: SourceRow[]; hosts: HostRow[] } {
  const rows = getDb().prepare('SELECT host, SUM(views) AS views FROM audience_sources WHERE day >= ? AND day <= ? GROUP BY host ORDER BY views DESC, host').all(from, to) as unknown as { host: string; views: number }[];
  const hosts = rows.map((r) => ({ host: r.host, group: sourceGroup(r.host), views: Number(r.views) }));
  const groups = SOURCE_GROUPS.map((group) => ({ group, label: SOURCE_LABEL[group], views: hosts.filter((h) => h.group === group).reduce((n, h) => n + h.views, 0) })).filter((g) => g.views > 0);
  return { groups: groups.sort((a, b) => b.views - a.views), hosts: hosts.filter((h) => h.host && h.host !== 'other') };
}

/** The finished days that can be fairly compared, and the days of the period before they are compared with, one for one. */
interface Compared { now: string[]; before: string[] }
export interface Comparison {
  now: number; before: number;
  /** How many days are compared, of how many finished ones in the period. */
  days: number; finished: number;
}
/** Why there is no comparison: numbers are not kept that long, counting is too new, or too many days were not counted. */
export type NoComparison = 'kept' | 'new' | 'gap';

export interface Report {
  from: string; to: string;
  /** The first day with numbers, or null when nothing was counted yet. */
  since: string | null;
  /** There were numbers before `since`, past the time they are kept. */
  older: boolean;
  /** How long they are kept, in months. */
  months: number;
  total: number;
  /** Whole days only, so never today. */
  compared: Comparison | NoComparison;
  /** Null for a day counting was off. The last one is today, which is not over. */
  days: { day: string; views: number | null }[];
  pages: PageRow[];
  stories: PageRow[];
  /** Null for someone who sees only their own stories: these are not kept page by page. */
  sources: ReturnType<typeof sourceTotals> | null;
  /** `small`: how many more had fewer than SMALL_CAMPAIGN arrivals. They are not named. */
  campaigns: { rows: CampaignRow[]; small: number } | null;
}

export async function report(length: number, reach: Reach, may: May, limit = 50): Promise<Report> {
  // Looking at the dashboard as another role changes nothing, so what is waiting is written later (issue #245).
  if (!viewingNow()) flush();
  const live = await shown();
  const db = getDb(), { months } = audienceSettings();
  const to = zoneDay(), from = addDays(to, 1 - length), prevFrom = addDays(from, -length), cutoff = keptFrom(to, months);
  // Each day of counting, and whether its numbers are still here. Today is one: this screen is only there while counting is on.
  const counted = countedDays(to);
  const any = !!db.prepare('SELECT 1 FROM audience_pages LIMIT 1').get();
  if (any) counted.set(to, true);
  const started = [...counted.keys()][0] ?? null;
  const since = any ? [...counted].find(([, kept]) => kept)?.[0] ?? null : null;

  // A day counts as whole when the days beside it were counted too: the day counting was turned on or off is only a part.
  const whole = (day: string) => counted.get(day) === true && counted.has(addDays(day, -1)) && counted.has(addDays(day, 1));
  const finished = Array.from({ length: length - 1 }, (_, i) => addDays(from, i));
  const fair = finished.filter((day) => whole(day) && whole(addDays(day, -length)));
  const compared: Compared = { now: fair, before: fair.map((day) => addDays(day, -length)) };
  const enough = (n: number) => n * 2 >= finished.length;

  const s = seen(reach);
  const rows = db.prepare(`SELECT day, SUM(views) AS views FROM audience_pages WHERE day >= ? AND day <= ? AND ${s.sql} GROUP BY day`).all(prevFrom, to, ...s.args) as unknown as { day: string; views: number }[];
  const by = new Map(rows.map((r) => [r.day, Number(r.views)]));
  const sum = (list: string[]) => list.reduce((n, day) => n + (by.get(day) ?? 0), 0);
  const days: Report['days'] = [];
  // From the first counted day on: days before counting began are not days with no readers.
  if (since) for (let day = since > from ? since : from; day <= to; day = addDays(day, 1)) days.push({ day, views: counted.get(day) ? by.get(day) ?? 0 : null });
  const all = reach ? [] : campaignTotals(from, to);
  const pagesOf = (storiesOnly: boolean) => topPages(from, to, compared, reach, storiesOnly, limit, live, may);
  return {
    from, to, since, months,
    older: !!since && started! < since,
    total: days.reduce((n, d) => n + (d.views ?? 0), 0),
    compared: fair.length && enough(fair.length) ? { now: sum(compared.now), before: sum(compared.before), days: fair.length, finished: finished.length }
      : !enough(finished.filter((day) => addDays(day, -length) >= cutoff).length) ? 'kept'
      : !started || !enough(finished.filter((day) => addDays(day, -length) > started).length) ? 'new' : 'gap',
    days,
    pages: await pagesOf(false),
    stories: await pagesOf(true),
    sources: reach ? null : sourceTotals(from, to),
    campaigns: reach ? null : { rows: all.filter((c) => c.views >= SMALL_CAMPAIGN), small: all.filter((c) => c.views < SMALL_CAMPAIGN).length },
  };
}

/** A host name compared the way it is written: lower case, without "www." or a closing dot. */
const bare = (host: string): string => host.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');

/** This site's own host names. */
export function ownHosts(request: Request): Set<string> {
  const names = [request.headers.get('host'), new URL(request.url).host, ...(process.env.ALLOWED_ORIGINS || '').split(',')];
  if (process.env.SITE_URL) { try { names.push(new URL(process.env.SITE_URL).host); } catch { /* not an address */ } }
  return new Set(names.flatMap((n) => { const host = bare(String(n ?? '').trim().split(':')[0]); return host ? [host] : []; }));
}
