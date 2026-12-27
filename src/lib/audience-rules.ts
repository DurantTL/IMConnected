// Visitor numbers (issue #279): the rules for what may be counted. Pure: no database, no imports, so tests can load it.
// Everything a browser sends is read here, and only a tidy, bounded value ever comes out.

/** The periods the screen offers, in days. */
export const PERIODS = [7, 28, 90, 365] as const;
export type Period = (typeof PERIODS)[number];
export const periodLabel = (days: Period): string => (days === 365 ? '12 months' : `${days} days`);
export const readPeriod = (v: unknown): Period => PERIODS.find((p) => String(p) === v) ?? 28;

/** How long totals can be kept, in months. */
export const KEEP_MONTHS = [3, 6, 13, 25, 37] as const;
export const DEFAULT_MONTHS = 25;

/** The limits of one day. What is past them is added to "other". */
export const HOSTS_A_DAY = 200;
export const CAMPAIGNS_A_DAY = 100;
export const TAG_MAX = 40;
export const PATH_MAX = 200;

/** A day (YYYY-MM-DD) moved by a number of days. */
export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** The first day still kept when totals are kept for `months`. */
export function keptFrom(today: string, months: number): string {
  const [y, m, d] = today.split('-').map(Number);
  // The last day of the earlier month stands in for a day it does not have (31 May less 3 months is 28 February).
  const last = new Date(Date.UTC(y, m - months, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 - months, Math.min(d, last))).toISOString().slice(0, 10);
}

/**
 * The shape of an address of a public page: no query, no fragment, no closing slash, and the page number of a list
 * left off, so every page of a list counts as that list. Null for anything else. Whether such a page exists is asked
 * separately (audience.ts).
 */
export function readPagePath(v: unknown): string | null {
  if (typeof v !== 'string' || !v.startsWith('/') || v.length > PATH_MAX || !/^[A-Za-z0-9/._-]*$/.test(v) || v.includes('//')) return null;
  const path = v.replace(/\/+$/, '').replace(/\/page\/\d{1,6}$/, '') || '/';
  return path.split('/').some((p) => p === '.' || p === '..') ? null : path;
}

/** A host name as it is kept, or null. Only real names: no address numbers, ports, user names or single words. */
export function cleanHost(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 120) return null;
  const host = v.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  if (host.length > 100 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})$/.test(host)) return null;
  return host;
}

export const SOURCE_GROUPS = ['direct', 'search', 'social', 'email', 'sites', 'other'] as const;
export type SourceGroup = (typeof SOURCE_GROUPS)[number];
export const SOURCE_LABEL: Record<SourceGroup, string> = {
  direct: 'Direct or unknown', search: 'Search engines', social: 'Social media', email: 'Email', sites: 'Other websites', other: 'Everything else',
};
const EMAIL = /^(?:mail\.google\.com|mail\.yahoo\.com|outlook\.(?:live|office|office365)\.com|mail\.aol\.com|mail\.proton\.me)$/;
const SEARCH = /^(?:(?:news\.)?google\.[a-z]{2,3}(?:\.[a-z]{2})?|bing\.com|duckduckgo\.com|(?:[a-z]{2}\.)?search\.yahoo\.com|yahoo\.com|ecosia\.org|search\.brave\.com|baidu\.com|yandex\.(?:ru|com)|startpage\.com|qwant\.com)$/;
const SOCIAL = /(?:^|\.)(?:facebook\.com|fb\.com|fb\.me|instagram\.com|t\.co|x\.com|twitter\.com|youtube\.com|youtu\.be|linkedin\.com|lnkd\.in|pinterest\.com|reddit\.com|threads\.net|threads\.com|nextdoor\.com|tiktok\.com|bsky\.app|whatsapp\.com)$/;
export function sourceGroup(host: string): SourceGroup {
  if (!host) return 'direct';
  if (host === 'other') return 'other';
  return EMAIL.test(host) ? 'email' : SEARCH.test(host) ? 'search' : SOCIAL.test(host) ? 'social' : 'sites';
}

/**
 * One campaign tag: lower case, spaces become dashes, and only letters, numbers, dot, dash and underscore. Anything
 * else is dropped whole, and so is what looks like an email address or a telephone number.
 */
export function cleanTag(v: unknown): string {
  if (typeof v !== 'string' || v.length > 100) return '';
  const tag = v.trim().toLowerCase().replace(/\s+/g, '-');
  if (!tag || tag.length > TAG_MAX || !/^[a-z0-9._-]+$/.test(tag)) return '';
  // Dates are ordinary in campaign names, so they are set aside before looking for a long number.
  const rest = tag.replace(/(^|[._a-z-])(?:19|20)\d\d([._-]?)(?:0[1-9]|1[0-2])\2(?:0[1-9]|[12]\d|3[01])(?=$|[._a-z-])/g, '$1x');
  if (/(?:\d[._-]*){7}/.test(rest)) return '';
  // "name.at.example.com" and the like.
  if (/(?:^|[._-])at[._-].*[._-](?:com|org|net|edu)(?:$|[._-])/.test(tag)) return '';
  return tag;
}

/** One cell of a spreadsheet file. A value a spreadsheet would read as a formula starts with an apostrophe. */
export function csvCell(v: unknown): string {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
/** A whole file: UTF-8 with its mark, so a spreadsheet reads accents rightly. */
export const csvFile = (rows: readonly (readonly unknown[])[]): string => `\uFEFF${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
