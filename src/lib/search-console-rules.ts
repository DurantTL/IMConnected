// Google Search Console (issue #281): the rules for periods, properties and what is kept of Google's answer. Pure: no
// database and no requests, so tests can load it. Search words are written by strangers: they are cut down here, and
// words that are clearly an email address or a telephone number never get further.
import { addDays, keptFrom, privateWords, readPagePath } from './audience-rules';

export const SC_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';

export const SC_PERIODS = ['28d', '3m', '12m'] as const;
export type ScPeriod = (typeof SC_PERIODS)[number];
export const SC_PERIOD_LABEL: Record<ScPeriod, string> = { '28d': '28 days', '3m': '3 months', '12m': '12 months' };
export const readScPeriod = (v: unknown): ScPeriod => SC_PERIODS.find((p) => p === v) ?? '28d';

export interface Span { from: string; to: string }
/**
 * The days asked for, ending on the last day Google has figures for, and the same length before them. Twelve months have
 * nothing before them: Google keeps 16 months.
 */
export function spans(period: ScPeriod, to: string): { now: Span; before: Span | null } {
  const startOf = (end: string) => (period === '28d' ? addDays(end, -27) : addDays(keptFrom(end, period === '3m' ? 3 : 12), 1));
  const from = startOf(to);
  if (period === '12m') return { now: { from, to }, before: null };
  const end = addDays(from, -1);
  return { now: { from, to }, before: { from: startOf(end), to: end } };
}

/** Today where Google counts its days (Pacific Time). */
export const googleDay = (at = Date.now()): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

// ---------- properties ----------

export type Cover = 'ok' | 'other-site' | 'not-https' | 'part' | 'unverified' | 'kind';
export const COVER_WHY: Record<Exclude<Cover, 'ok'>, string> = {
  'other-site': 'It is for another website address.',
  'not-https': 'It is for the address with a different start (http or https).',
  part: 'It covers only part of this website.',
  unverified: 'This Google account has not verified it.',
  kind: 'It is not a website property.',
};
/** A property that is safe to keep and to put in a path: a web address or a sc-domain: name. */
export const tidyProperty = (v: unknown): string =>
  typeof v === 'string' && v.length <= 300 && /^(?:sc-domain:[a-z0-9.-]+|https?:\/\/[^\s"'<>\\?#]+)$/i.test(v) ? v : '';

/** Does the property hold every page of this site? */
export function propertyCovers(property: string, site: string, permission = 'siteOwner'): Cover {
  const value = tidyProperty(property);
  if (!value) return 'kind';
  if (permission === 'siteUnverifiedUser') return 'unverified';
  try {
    const own = new URL(`${site.replace(/\/+$/, '')}/`);
    if (value.toLowerCase().startsWith('sc-domain:')) {
      const domain = value.slice('sc-domain:'.length).toLowerCase();
      return own.hostname === domain || own.hostname.endsWith(`.${domain}`) ? 'ok' : 'other-site';
    }
    const p = new URL(value);
    if (p.hostname !== own.hostname || p.port !== own.port) return p.protocol !== own.protocol && p.hostname === own.hostname ? 'not-https' : 'other-site';
    if (p.protocol !== own.protocol) return 'not-https';
    return own.pathname.startsWith(p.pathname) ? 'ok' : 'part';
  } catch {
    return 'other-site';
  }
}

/** A domain property holds other websites on the domain too, so only this one's pages are asked for. */
export const siteFilter = (property: string, site: string): string => (property.startsWith('sc-domain:') ? `://${new URL(site).host}/` : '');

/** The path on this site of a page address Google gives, or '' for anything else. */
export function pathOn(site: string, address: unknown): string {
  if (typeof address !== 'string' || address.length > 600) return '';
  try {
    const u = new URL(address), own = new URL(`${site.replace(/\/+$/, '')}/`);
    if (u.host !== own.host || !u.pathname.startsWith(own.pathname)) return '';
    const path = readPagePath(u.pathname.slice(own.pathname.length - 1)) ?? '';
    return /^\/(?:admin|api)(?:\/|$)/.test(path) ? '' : path;
  } catch {
    return '';
  }
}

// ---------- the figures ----------

export interface Numbers { clicks: number; shown: number; place: number }
export interface Line extends Numbers { before: Numbers | null }
export interface WordLine extends Line { words: string }
export interface PageLine extends Line { path: string }
export interface CloseLine extends Numbers { words: string; path: string }
export interface Figures {
  period: ScPeriod;
  now: Span;
  before: Span | null;
  total: Numbers;
  totalBefore: Numbers | null;
  words: WordLine[];
  pages: PageLine[];
  close: CloseLine[];
  /** Searches left out because they look like an email address or a telephone number. */
  leftOut: number;
}

export const WORDS_KEPT = 500;
export const PAGES_KEPT = 200;
export const CLOSE_KEPT = 20;
export const WORDS_MAX = 200;
/** "Close to page one": about the bottom of page one and the whole of page two. */
export const CLOSE_PLACE = [8, 20] as const;
/** How often a search must have shown the site before it is worth working on. */
export const CLOSE_SHOWN: Record<ScPeriod, number> = { '28d': 20, '3m': 50, '12m': 150 };

export interface ApiRow { keys?: unknown; clicks?: unknown; impressions?: unknown; position?: unknown }
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(Math.round(v), 1e12) : 0);
export const numbers = (r: ApiRow | undefined): Numbers => ({
  clicks: count(r?.clicks),
  shown: count(r?.impressions),
  place: typeof r?.position === 'number' && Number.isFinite(r.position) && r.position > 0 ? Math.round(Math.min(r.position, 10_000) * 10) / 10 : 0,
});
const key = (r: ApiRow, i: number): string => (Array.isArray(r.keys) && typeof r.keys[i] === 'string' ? (r.keys[i] as string) : '');

/** One search as it is kept: one line without control or text-direction override characters. '' when it is not kept. */
export function tidyWords(v: string): { words: string; isPrivate: boolean } {
  const words = v.toWellFormed().replace(/[\p{Cc}\p{Zl}\p{Zp}\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!words || words.length > WORDS_MAX) return { words: '', isPrivate: false };
  return privateWords(words) ? { words: '', isPrivate: true } : { words, isPrivate: false };
}

/** Rows that come to the same key are one: places are weighed by how often each was shown. */
function merge(rows: ApiRow[], keyOf: (r: ApiRow) => string): Map<string, Numbers> {
  const out = new Map<string, Numbers>();
  for (const r of rows) {
    const k = keyOf(r);
    if (!k) continue;
    const n = numbers(r), had = out.get(k);
    if (!had) out.set(k, n);
    else {
      const shown = had.shown + n.shown;
      out.set(k, { clicks: had.clicks + n.clicks, shown, place: shown ? Math.round(((had.place * had.shown + n.place * n.shown) / shown) * 10) / 10 : had.place });
    }
  }
  return out;
}

export interface Answers { total: ApiRow[]; totalBefore: ApiRow[] | null; words: ApiRow[]; wordsBefore: ApiRow[] | null; pages: ApiRow[]; pagesBefore: ApiRow[] | null; pairs: ApiRow[] }

export function figuresOf(period: ScPeriod, to: string, a: Answers, site: string): Figures {
  const hidden = new Set<string>();
  const wordsOf = (r: ApiRow) => {
    const t = tidyWords(key(r, 0));
    if (t.isPrivate) hidden.add(key(r, 0));
    return t.words;
  };
  const words = merge(a.words, wordsOf), wordsBefore = a.wordsBefore && merge(a.wordsBefore, wordsOf);
  const pageOf = (r: ApiRow) => pathOn(site, key(r, 0));
  const pages = merge(a.pages, pageOf), pagesBefore = a.pagesBefore && merge(a.pagesBefore, pageOf);
  // The page that shows most often for each search.
  const best = new Map<string, { path: string; shown: number }>();
  for (const r of a.pairs) {
    const w = wordsOf(r), path = pathOn(site, key(r, 1)), shown = count(r.impressions);
    if (w && path && shown > (best.get(w)?.shown ?? -1)) best.set(w, { path, shown });
  }
  const byUse = <T extends Numbers>(x: T, y: T) => y.clicks - x.clicks || y.shown - x.shown;
  const close = [...words]
    .filter(([, n]) => n.place >= CLOSE_PLACE[0] && n.place <= CLOSE_PLACE[1] && n.shown >= CLOSE_SHOWN[period])
    // What each could bring: the times it was shown and not opened.
    .sort(([, x], [, y]) => (y.shown - y.clicks) - (x.shown - x.clicks))
    .slice(0, CLOSE_KEPT)
    .map(([w, n]) => ({ words: w, path: best.get(w)?.path ?? '', ...n }));
  const { now, before } = spans(period, to);
  return {
    period, now, before,
    total: numbers(a.total[0]),
    totalBefore: a.totalBefore ? numbers(a.totalBefore[0]) : null,
    words: [...words].map(([w, n]) => ({ words: w, ...n, before: wordsBefore?.get(w) ?? null })).sort(byUse).slice(0, WORDS_KEPT),
    pages: [...pages].map(([path, n]) => ({ path, ...n, before: pagesBefore?.get(path) ?? null })).sort(byUse).slice(0, PAGES_KEPT),
    close,
    leftOut: hidden.size,
  };
}
