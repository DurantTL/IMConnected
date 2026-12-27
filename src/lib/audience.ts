// Visitor numbers (issue #279): the only reader and writer of the audience tables. Counts are added up in memory and
// written together every so often and when the server stops, so a page view never waits for the database. Nothing about
// who looked is kept anywhere: there is no address, browser, cookie or time in any of it.
import { getDb } from './db';
import { featureOn, sitePathOff } from './features';
import { getSection } from './sections';
import { kindBySlug } from './family-rules';
import { languageBySlug } from './languages';
import { zoneDay } from './organization';
import { audit } from './auth/audit';
import { tx } from './drafts';
import {
  addDays, CAMPAIGNS_A_DAY, cleanHost, cleanTag, DEFAULT_MONTHS, HOSTS_A_DAY, KEEP_MONTHS, keptFrom, readPagePath,
  SOURCE_GROUPS, SOURCE_LABEL, sourceGroup, type SourceGroup,
} from './audience-rules';

// ---------- is it a page of this site? ----------
const FIXED = new Set(['/', '/search', '/submit', '/announcements', '/churches', '/issues', '/style-guide']);

function exists(path: string): boolean {
  if (sitePathOff(path)) return false;
  if (FIXED.has(path)) return true;
  const [, first, second, ...rest] = path.split('/');
  const has = (sql: string, ...args: (string | number)[]) => !!getDb().prepare(sql).get(...args);
  const section = getSection(first);
  if (section) return !rest.length && (second === undefined || !!section.areas?.some((a) => a.key === second));
  if (first === 'groups') return featureOn('groups') && !rest.length && (second === undefined || has('SELECT 1 FROM site_groups WHERE key = ? AND removed_at IS NULL', second));
  if (first === 'family-notices') return featureOn('familynotices') && !rest.length && (second === undefined || kindBySlug(second) !== undefined);
  if (second === undefined || rest.length) return false;
  if (first === 'stories') return has("SELECT 1 FROM stories WHERE slug = ? AND status = 'live' AND draft = 0", second);
  if (first === 'pages') return has('SELECT 1 FROM pages WHERE live_slug = ? AND live = 1', second);
  if (first === 'issues') return /^[1-9]\d{0,3}$/.test(second) && has("SELECT 1 FROM stories WHERE newsletter_issue = ? AND status = 'live' AND draft = 0", Number(second));
  if (first === 'authors') return has('SELECT 1 FROM authors WHERE slug = ? AND visible = 1', second);
  if (first === 'churches') return has('SELECT 1 FROM churches WHERE slug = ? AND visible = 1', second);
  if (first === 'topics') return has('SELECT 1 FROM topics WHERE slug = ? AND hidden = 0', second);
  if (first === 'series') return has('SELECT 1 FROM series WHERE slug = ? AND hidden = 0', second);
  if (first === 'language') return featureOn('languages') && !!languageBySlug(second);
  return false;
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

/** Add one to a row; a new row past `most` of its day goes to `over` instead. */
function add(map: Map<string, number>, key: string, most = WAITING_MAX, day = '', over = ''): void {
  if (!map.has(key) && day) {
    let sameDay = 0;
    for (const k of map.keys()) if (k.startsWith(day + SEP)) sameDay++;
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
export function record(hit: Hit): boolean {
  const path = readPagePath(hit.page);
  if (!path || !exists(path)) return false;
  start();
  const day = zoneDay();
  add(pages, day + SEP + path);
  if (typeof hit.referrer !== 'string') return true;
  if (!hit.own.has(bare(hit.referrer))) {
    const host = hit.referrer === '' ? '' : cleanHost(hit.referrer) ?? 'other';
    add(sources, day + SEP + host, HOSTS_A_DAY, day, day + SEP + 'other');
  }
  const tags = [cleanTag(hit.source), cleanTag(hit.medium), cleanTag(hit.campaign)];
  if (tags.some(Boolean)) add(campaigns, [day, ...tags].join(SEP), CAMPAIGNS_A_DAY, day, [day, 'other', '', ''].join(SEP));
  return true;
}

export function forgetWaiting(): void {
  pages.clear();
  sources.clear();
  campaigns.clear();
}

let prunedOn = '';

/** Write what is waiting, in one transaction. A database busy with something else is tried again next time. */
export function flush(): void {
  if (!pages.size && !sources.size && !campaigns.size) return;
  // Turned off since: what was not yet written is not kept.
  if (!featureOn('visitors')) return forgetWaiting();
  try {
    const db = getDb();
    // Never hold the server up waiting for another writer.
    const before = (db.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout;
    db.exec('PRAGMA busy_timeout = 50;');
    try {
      tx(() => {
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
        const countCampaigns = db.prepare('SELECT COUNT(*) n FROM audience_campaigns WHERE day = ?');
        for (const [key, n] of campaigns) {
          let [day, s, m, c] = key.split(SEP);
          if (!hasCampaign.get(day, s, m, c) && Number((countCampaigns.get(day) as { n: number }).n) >= CAMPAIGNS_A_DAY) [s, m, c] = ['other', '', ''];
          campaign.run(day, s, m, c, n);
        }
      });
      forgetWaiting();
      complained = false;
    } finally {
      db.exec(`PRAGMA busy_timeout = ${Number(before) || 0};`);
    }
    // Old totals also go on a site nobody signs in to for weeks.
    if (prunedOn !== zoneDay()) { pruneAudience(); prunedOn = zoneDay(); }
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

/** Remove totals older than the time they are kept. Runs with the daily cleanup, on or off. */
export function pruneAudience(): number {
  const cutoff = keptFrom(zoneDay(), audienceSettings().months);
  let removed = 0;
  for (const table of ['audience_pages', 'audience_sources', 'audience_campaigns']) removed += Number(getDb().prepare(`DELETE FROM ${table} WHERE day < ?`).run(cutoff).changes);
  return removed;
}

export type SettingsSave = 'saved' | 'unchanged' | 'conflict' | 'invalid';
export function saveAudienceSettings(months: number, expected: number, userId: number, ip: string): SettingsSave {
  if (!(KEEP_MONTHS as readonly number[]).includes(months) || !Number.isSafeInteger(expected) || expected < 0) return 'invalid';
  const result = tx((): SettingsSave => {
    const now = audienceSettings();
    if (now.version !== expected) return 'conflict';
    if (now.months === months) return 'unchanged';
    getDb().prepare('INSERT INTO audience_settings (id, months, version, updated_by, updated_at) VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET months = excluded.months, version = excluded.version, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
      .run(months, expected + 1, userId, Date.now());
    audit('audience.settings', { userId, target: 'site:audience', detail: { version: expected + 1, changed: ['months'] }, ip });
    return 'saved';
  });
  if (result === 'saved') pruneAudience();
  return result;
}

export function deleteAllNumbers(userId: number, ip: string): void {
  forgetWaiting();
  tx(() => {
    for (const table of ['audience_pages', 'audience_sources', 'audience_campaigns']) getDb().exec(`DELETE FROM ${table}`);
    audit('audience.delete_all', { userId, target: 'site:audience', ip });
  });
}

// ---------- reading ----------
/** null = everything; otherwise only the stories of these sections and groups (permissions.audienceReach). */
export type Reach = null | { sections: string[]; groups: string[] };

/** SQL over audience_pages.path for what `reach` may see. */
function seen(reach: Reach): { sql: string; args: string[] } {
  if (!reach) return { sql: '1', args: [] };
  const where: string[] = [], args: string[] = [];
  const list = (column: string, values: string[]) => { if (values.length) { where.push(`${column} IN (${values.map(() => '?').join(',')})`); args.push(...values); } };
  list('section', reach.sections);
  list('group_key', reach.groups);
  if (!where.length) return { sql: '0', args: [] };
  return { sql: `(path LIKE '/stories/%' AND substr(path, 10) IN (SELECT slug FROM stories WHERE ${where.join(' OR ')}))`, args };
}

export interface PageRow { path: string; title: string; href: string | null; views: number; before: number }
const OTHER_PAGES: Record<string, string> = {
  '/': 'Home page', '/search': 'Search', '/submit': 'Send us a story', '/announcements': 'Announcements', '/issues': 'Newsletter issues',
  '/style-guide': 'Style guide', '/churches': 'Churches and schools', '/groups': 'Groups', '/family-notices': 'Family notices',
};

/** The name of a page and, while it is there to open, its address. */
function named(path: string): { title: string; href: string | null } {
  const [, first, second] = path.split('/');
  const here = { href: path === '/' ? '/' : `${path}/` };
  if (OTHER_PAGES[path]) return { title: OTHER_PAGES[path], ...here };
  const get = (sql: string, ...args: (string | number)[]) => getDb().prepare(sql).get(...args) as { name: string; on: number } | undefined;
  const from = (row: { name: string; on: number } | undefined, label: string) => (row ? { title: `${label}${row.name}`, href: row.on ? here.href : null } : { title: path, href: null });
  const section = getSection(first);
  if (section) return { title: second ? `${section.label}: ${section.areas?.find((a) => a.key === second)?.label ?? second}` : section.label, ...here };
  if (first === 'stories') return from(get("SELECT title AS name, (status = 'live' AND draft = 0) AS \"on\" FROM stories WHERE slug = ?", second), '');
  if (first === 'pages') return from(get("SELECT COALESCE(CASE WHEN json_valid(COALESCE(live_content, content)) THEN json_extract(COALESCE(live_content, content), '$.title') END, slug) AS name, live AS \"on\" FROM pages WHERE live_slug = ?", second), '');
  if (first === 'authors') return from(get('SELECT name, visible AS "on" FROM authors WHERE slug = ?', second), 'Author: ');
  if (first === 'churches') return from(get('SELECT name, visible AS "on" FROM churches WHERE slug = ?', second), '');
  if (first === 'topics') return from(get('SELECT name, (hidden = 0) AS "on" FROM topics WHERE slug = ?', second), 'Topic: ');
  if (first === 'series') return from(get('SELECT name, (hidden = 0) AS "on" FROM series WHERE slug = ?', second), 'Series: ');
  if (first === 'groups') return from(get('SELECT name, (removed_at IS NULL) AS "on" FROM site_groups WHERE key = ?', second), '');
  if (first === 'issues') return { title: `Issue ${second}`, ...here };
  if (first === 'language') return { title: `Stories in ${languageBySlug(second)?.english ?? second}`, ...here };
  if (first === 'family-notices') return { title: `Family notices: ${second.replace(/-/g, ' ')}`, ...here };
  return { title: path, href: null };
}

/** The most read pages between two days, with their views in the period before. `limit` 0 = all of them. */
function topPages(from: string, to: string, prevFrom: string, reach: Reach, storiesOnly: boolean, limit: number): PageRow[] {
  const s = seen(reach);
  const only = storiesOnly ? " AND path LIKE '/stories/%'" : '';
  const rows = getDb().prepare(`SELECT path, SUM(CASE WHEN day >= ? THEN views ELSE 0 END) AS views, SUM(CASE WHEN day < ? THEN views ELSE 0 END) AS before
    FROM audience_pages WHERE day >= ? AND day <= ? AND ${s.sql}${only} GROUP BY path HAVING views > 0 ORDER BY views DESC, path${limit ? ` LIMIT ${Math.floor(limit)}` : ''}`)
    .all(from, from, prevFrom, to, ...s.args) as unknown as { path: string; views: number; before: number }[];
  return rows.map((r) => ({ path: r.path, views: Number(r.views), before: Number(r.before), ...named(r.path) }));
}

export interface CampaignRow { source: string; medium: string; campaign: string; views: number }
/** Arrivals by campaign tags between two days, both included (issue #280 builds its links on these). */
export function campaignTotals(from: string, to: string): CampaignRow[] {
  return (getDb().prepare('SELECT source, medium, campaign, SUM(views) AS views FROM audience_campaigns WHERE day >= ? AND day <= ? GROUP BY source, medium, campaign ORDER BY views DESC, source, medium, campaign')
    .all(from, to) as unknown as CampaignRow[]).map((r) => ({ source: r.source, medium: r.medium, campaign: r.campaign, views: Number(r.views) }));
}

export interface SourceRow { group: SourceGroup; label: string; views: number }
export interface HostRow { host: string; group: SourceGroup; views: number }
function sourceTotals(from: string, to: string): { groups: SourceRow[]; hosts: HostRow[] } {
  const rows = getDb().prepare('SELECT host, SUM(views) AS views FROM audience_sources WHERE day >= ? AND day <= ? GROUP BY host ORDER BY views DESC, host').all(from, to) as unknown as { host: string; views: number }[];
  const hosts = rows.map((r) => ({ host: r.host, group: sourceGroup(r.host), views: Number(r.views) }));
  const groups = SOURCE_GROUPS.map((group) => ({ group, label: SOURCE_LABEL[group], views: hosts.filter((h) => h.group === group).reduce((n, h) => n + h.views, 0) })).filter((g) => g.views > 0);
  return { groups: groups.sort((a, b) => b.views - a.views), hosts: hosts.filter((h) => h.host && h.host !== 'other') };
}

export interface Report {
  from: string; to: string; prevFrom: string; prevTo: string;
  /** The first day with any number at all, or null. */
  since: string | null;
  total: number;
  /** Null when the period before is not all counted, so it would not be a fair comparison. */
  before: number | null;
  days: { day: string; views: number }[];
  pages: PageRow[];
  stories: PageRow[];
  /** Null for someone who sees only their own stories: these are not kept page by page. */
  sources: ReturnType<typeof sourceTotals> | null;
  campaigns: CampaignRow[] | null;
}

export function report(length: number, reach: Reach, limit = 50): Report {
  flush();
  const to = zoneDay(), from = addDays(to, 1 - length), prevTo = addDays(from, -1), prevFrom = addDays(prevTo, 1 - length);
  const since = (getDb().prepare('SELECT MIN(day) AS d FROM audience_pages').get() as { d: string | null }).d;
  const s = seen(reach);
  const rows = getDb().prepare(`SELECT day, SUM(views) AS views FROM audience_pages WHERE day >= ? AND day <= ? AND ${s.sql} GROUP BY day`).all(prevFrom, to, ...s.args) as unknown as { day: string; views: number }[];
  const by = new Map(rows.map((r) => [r.day, Number(r.views)]));
  const days: Report['days'] = [];
  // From the first counted day on: days before counting began are not days with no readers.
  if (since) for (let day = since > from ? since : from; day <= to; day = addDays(day, 1)) days.push({ day, views: by.get(day) ?? 0 });
  return {
    from, to, prevFrom, prevTo, since,
    total: days.reduce((n, d) => n + d.views, 0),
    before: since && since <= prevFrom ? rows.filter((r) => r.day <= prevTo).reduce((n, r) => n + Number(r.views), 0) : null,
    days,
    pages: topPages(from, to, prevFrom, reach, false, limit),
    stories: topPages(from, to, prevFrom, reach, true, limit),
    sources: reach ? null : sourceTotals(from, to),
    campaigns: reach ? null : campaignTotals(from, to),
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
