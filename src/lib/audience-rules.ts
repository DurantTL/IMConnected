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

/** Names used inside a home or an office: they can name a person or a computer, and mean nothing to anyone else. */
const PRIVATE_HOST = /\.(?:local|localhost|localdomain|home|lan|internal|intranet|private|corp|domain|workgroup|host|router|box|arpa)$/;
/** An address number written into a name, as home connections have them (adsl-203-0-113-7.example.net). */
const NUMBERED_HOST = /(?:^|[^0-9])\d{1,3}(?:[.-]\d{1,3}){3}(?:[^0-9]|$)/;
/** A host name as it is kept, or null. Only public names: no address numbers, ports, user names or single words. */
export function cleanHost(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 120) return null;
  const host = v.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  if (host.length > 100 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})$/.test(host)) return null;
  return PRIVATE_HOST.test(host) || NUMBERED_HOST.test(host) ? null : host;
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

// Mailbox services. The first list is distinctive enough to be found without anything between it and the name before it.
const MAIL = 'gmail|googlemail|hotmail|yahoo|ymail|rocketmail|outlook|icloud|aol|protonmail|comcast|sbcglobal|bellsouth|verizon|mchsi|mediacombb|netins|centurylink';
const MAIL_WORDS = 'live|msn|me|mac|mail|att|gmx|proton|fastmail|zoho|yandex|cox|charter';
const ADDRESSES = [
  // jane.doe.gmail.com, jane-doe-gmail-com
  new RegExp(`[a-z0-9][._-]*(?:${MAIL})[._-](?:com|net|org|me|co|ca)(?:$|[._-])`),
  new RegExp(`[a-z0-9][._-]+(?:${MAIL_WORDS})[._-](?:com|net|me|de|org)(?:$|[._-])`),
  // janedoe_at_gmail, janedoeatgmail (but great-outlook-2027 is no one's)
  new RegExp(`(?:^|[._-])at[._-]*(?:${MAIL})(?:$|[._-])`), new RegExp(`[a-z0-9]at(?:${MAIL})(?:$|[._-])`), new RegExp(`(?:^|[._-])at[._-]+(?:${MAIL_WORDS})$`),
  // jane.at.example.co.uk, jane-at-example-org. Words that are also ordinary (church, info) only after a dot: lunch-at-the-church.
  /(?:^|[._-])at[._-].*(?:[._-](?:com|org|net|edu|gov|mil)|\.(?:info|biz|church|[a-z]{2}))(?:$|[._-])/,
];
const DATE = /(^|[._a-z-])(?:(?:19|20)\d\d([._-]?)(?:0[1-9]|1[0-2])(?:\2(?:0[1-9]|[12]\d|3[01]))?|(?:0?[1-9]|1[0-2])([._-])(?:0?[1-9]|[12]\d|3[01])\3(?:19|20)\d\d|(?:0?[1-9]|1[0-2])[._-](?:19|20)\d\d)(?=$|[._a-z-])/g;
const YEARS = /(^|[a-z][._-]*)(?:19|20)\d\d(?:[._-](?:(?:19|20)\d\d|\d\d))?(?=[._-]*(?:[a-z]|$))/g;
// july-14-2026, may-29-31-2027, week-52-2026, 12-25-26 and psalm-119-105-112. Without a year, never when more numbers follow: that is not a date.
const DAY = '(?:0?[1-9]|[12]\\d|3[01])', YEAR = '(?:19|20)\\d\\d', NO_MORE = '(?![._-]*\\d)';
const SPOKEN = new RegExp(`(^|[._-])(?:(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[._-]*${DAY}(?:st|nd|rd|th)?(?:[._-]+${DAY})?(?:[._-]*${YEAR}(?!\\d)|${NO_MORE})|week[._-]*\\d\\d?[._-]+${YEAR}(?!\\d)|(?:psalms?|ps)[._-]*\\d{1,3}(?:[._-]\\d{1,3}){0,2}${NO_MORE})`, 'g');
const SHORT = new RegExp(`(^|[a-z][._-]*)(?:0?[1-9]|1[0-2])([._-])${DAY}\\2\\d\\d${NO_MORE}`, 'g');
/** A tag with its dates and years (ordinary in campaign names) set aside, so that any long number left is something else. */
const withoutDates = (tag: string): string => tag.replace(SPOKEN, '$1x').replace(SHORT, '$1x').replace(DATE, '$1x').replace(YEARS, '$1x');
const LONG_NUMBER = /(?:\d[._-]*){6}/;

/**
 * One campaign tag: lower case, spaces become dashes, and only letters, numbers, dot, dash and underscore. Anything
 * else is dropped whole, and so is what is clearly an email address or a telephone number. This can't know every name or
 * code, so docs/AUDIENCE.md and the screen say never to put one in a link.
 */
export function cleanTag(v: unknown): string {
  if (typeof v !== 'string' || v.length > 100) return '';
  const tag = v.trim().toLowerCase().replace(/\s+/g, '-');
  if (!tag || tag.length > TAG_MAX || !/^[a-z0-9._-]+$/.test(tag)) return '';
  if (LONG_NUMBER.test(withoutDates(tag))) return '';
  // A mail site as the source ("mail.yahoo.com") is no one's address.
  const rest = tag.replace(/^(?:mail|www|m|search|news)\./, '');
  return ADDRESSES.some((re) => re.test(rest)) ? '' : tag;
}

/** The three tags of one arrival. A number split over them is found too, and then none of them is kept. */
export function cleanTags(source: unknown, medium: unknown, campaign: unknown): [string, string, string] {
  const tags: [string, string, string] = [cleanTag(source), cleanTag(medium), cleanTag(campaign)];
  // jane.doe / at / gmail.com
  if (tags.slice(0, 2).some((t) => /(?:^|[._-])at$/.test(t)) && ADDRESSES.some((re) => re.test(tags.filter(Boolean).join('.')))) return ['', '', ''];
  const [s, m, c] = tags.map(withoutDates);
  return LONG_NUMBER.test([s, m, c].filter(Boolean).join('-')) || LONG_NUMBER.test(`${s}-${c}`) ? ['', '', ''] : tags;
}

// The endings an address written with words is recognised by. Spelled out ("example dot org") only the common ones: "in",
// "me" and "is" are words too.
const DOT_WORD = /[^a-z0-9]{1,3}dot[^a-z0-9]{1,3}(?=(?:com|net|org|edu|gov|mil|info|biz|church|io|us|co|uk|ca)(?![a-z0-9]))/g;
/** "jane at example.org", "jane(at)example.org": something, "at" on its own, then a name with a dot and an ending ("potluck at 5.pm" is a time). */
const AT_WORD = /\S[^a-z0-9]{1,3}at[^a-z0-9]{1,3}[^\s@]*\.(?:com|net|org|edu|gov|mil|info|biz|church|school|app|dev|(?![ap]m(?![a-z0-9]))[a-z]{2})(?![a-z0-9])/;

/**
 * Words typed into Google (issue #281) that are clearly an email address or a telephone number, so they are never kept.
 * The same idea as for campaign tags, for words with spaces. A safety net: it can't know a name, and "look at" before a
 * website's name is left out with the addresses.
 */
export function privateWords(words: string): boolean {
  const text = words.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
  if (AT_WORD.test(text.replace(DOT_WORD, '.'))) return true;
  // jane@example.org, jane @ example dot org, jane at example dot org, jane at gmail.com
  if (/[^\s@]\s?@\s?[a-z0-9-]+\s?(?:\.|\s(?:dot|\(dot\))\s)\s?[a-z]{2}/.test(text)) return true;
  if (/\S\s+(?:at|\(at\)|\[at\])\s+\S+\s+(?:dot|\(dot\)|\[dot\])\s+(?:com|net|org|edu|gov|info|io|us|co)\b/.test(text)) return true;
  if (new RegExp(`\\s(?:at|\\(at\\))\\s+(?:${MAIL})\\s?(?:\\.|\\sdot\\s)\\s?(?:com|net|org)\\b`).test(text)) return true;
  // One word written as a tag would be: jane.doe.gmail.com, jane-at-example-org.
  if (text.split(/\s+/).some((word) => ADDRESSES.some((re) => re.test(word)))) return true;
  return LONG_NUMBER.test(withoutDates(text.replace(/[^a-z0-9._]+/g, '-')));
}

/** A campaign with fewer arrivals than this in a period is only counted, not named: it may have been one person's link. */
export const SMALL_CAMPAIGN = 3;

/** One cell of a spreadsheet file. A value a spreadsheet would read as a formula starts with an apostrophe. */
export function csvCell(v: unknown): string {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
/** A whole file: UTF-8 with its mark, so a spreadsheet reads accents rightly. */
export const csvFile = (rows: readonly (readonly unknown[])[]): string => `\uFEFF${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
