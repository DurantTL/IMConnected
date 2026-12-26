// The pure rules of issue #262: the search settings, words that mean the same, typing mistakes and what may be kept of a
// search that found nothing. No database or Astro here (search-store.ts and search-run.ts use it). Explicit .ts imports
// so tests can load it. Every step is bounded: the server has one thread.
import { fold, ftsQuery, matchRules, parseQuery } from './search.ts';

export const SEARCH_LIMITS = {
  groups: 100,
  groupMin: 2,
  groupMax: 10,
  memberChars: 40,
  memberWords: 4,
  pins: 100,
  pinChars: 60,
  pinWords: 6,
  /** Alternatives searched for one word or phrase (a word may be in several groups). */
  alternatives: 20,
  missChars: 60,
  missWords: 6,
  missRows: 500,
  missDays: 90,
} as const;

export interface Pin { words: string; slug: string }
export interface SearchSettings { typo: boolean; log: boolean; synonyms: string[][]; pins: Pin[] }
export const DEFAULT_SEARCH_SETTINGS: SearchSettings = { typo: true, log: false, synonyms: [], pins: [] };

const WORD_RE = /[\p{L}\p{N}]+/gu;
const nfkc = (s: string): string => { try { return s.normalize('NFKC'); } catch { return s; } };
/** The words of a typed word or phrase, lower case, as a search would read them. */
export const wordsIn = (s: string): string[] => nfkc(s).toLowerCase().match(WORD_RE) ?? [];
/** How two phrases are compared: folded words, each once, because parseQuery() drops a repeated word from a search. */
export const phraseKey = (s: string): string => [...new Set(wordsIn(s))].map(fold).join(' ');

type Cleaned = { ok: true; value: string } | { ok: false; error: string };

/** A word or short phrase for a list, refused (never cut) when too long. */
export function cleanPhrase(raw: string, maxChars: number, maxWords: number): Cleaned {
  if (raw.length > maxChars * 4) return { ok: false, error: `Keep each entry to ${maxChars} characters and ${maxWords} words.` };
  const words = wordsIn(raw);
  const value = words.join(' ');
  if (!words.length) return { ok: false, error: 'Type a word.' };
  if (value.length > maxChars || words.length > maxWords) return { ok: false, error: `Keep each entry to ${maxChars} characters and ${maxWords} words.` };
  return { ok: true, value };
}

/** "kids, children, little ones" as a group of words that mean the same. */
export function cleanGroup(raw: string): { ok: true; group: string[] } | { ok: false; error: string } {
  const { groupMin, groupMax, memberChars, memberWords } = SEARCH_LIMITS;
  if (raw.length > 2000) return { ok: false, error: `Add at most ${groupMax} words or phrases at a time.` };
  const group: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[,;=\n]/)) {
    if (!part.trim()) continue;
    const cleaned = cleanPhrase(part, memberChars, memberWords);
    if (!cleaned.ok) return cleaned;
    const key = phraseKey(cleaned.value);
    if (!seen.has(key)) { seen.add(key); group.push(cleaned.value); }
  }
  if (group.length < groupMin) return { ok: false, error: `Type at least ${groupMin} different words or phrases, separated by commas.` };
  if (group.length > groupMax) return { ok: false, error: `A group holds at most ${groupMax} words or phrases.` };
  return { ok: true, group };
}

/** A story's address as typed: its slug, /stories/<slug>/ or a full web address ending that way. */
export function slugFrom(raw: string): string {
  const text = raw.trim().slice(0, 500);
  const path = /(?:^|\/)stories\/([a-z0-9-]+)\/?(?:[?#].*)?$/.exec(text);
  const slug = path ? path[1] : text.replace(/^\/+|\/+$/g, '');
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length <= 200 ? slug : '';
}

/** The stored row, leniently: anything that can't be read is the default, a bad entry is left out. */
export function readSearchSettings(raw: string | null | undefined): SearchSettings {
  let o: Record<string, unknown> = {};
  try {
    const v = JSON.parse(raw ?? '{}');
    if (v && typeof v === 'object' && !Array.isArray(v)) o = v;
  } catch { /* the defaults */ }
  const synonyms = (Array.isArray(o.synonyms) ? o.synonyms : []).slice(0, SEARCH_LIMITS.groups).flatMap((g) => {
    if (!Array.isArray(g)) return [];
    const group = g.filter((m): m is string => typeof m === 'string' && m.length <= SEARCH_LIMITS.memberChars && wordsIn(m).length > 0).slice(0, SEARCH_LIMITS.groupMax);
    return group.length >= SEARCH_LIMITS.groupMin ? [group] : [];
  });
  const pins = (Array.isArray(o.pins) ? o.pins : []).slice(0, SEARCH_LIMITS.pins).flatMap((p) =>
    p && typeof p.words === 'string' && p.words.length <= SEARCH_LIMITS.pinChars && typeof p.slug === 'string' && slugFrom(p.slug) === p.slug
      ? [{ words: p.words, slug: p.slug }] : []);
  return { typo: o.typo !== false, log: o.log === true, synonyms, pins };
}

// ---------- words that mean the same ----------

/** A typed word or phrase of the search, and what else means it (each as its words). */
export interface Segment { words: string[]; alternatives: string[][] }

/** The search's words cut into phrases the groups know (longest first) and single words. */
export function segments(terms: string[], synonyms: string[][]): Segment[] {
  const byKey = new Map<string, Map<string, string[]>>();
  for (const group of synonyms) {
    const members = group.map((m) => ({ key: phraseKey(m), words: wordsIn(m) }));
    for (const m of members) {
      const others = byKey.get(m.key) ?? new Map<string, string[]>();
      for (const other of members) if (other.key !== m.key && others.size < SEARCH_LIMITS.alternatives) others.set(other.key, other.words);
      byKey.set(m.key, others);
    }
  }
  const folded = terms.map(fold);
  const out: Segment[] = [];
  for (let i = 0; i < terms.length;) {
    let used = 1, alternatives: string[][] = [];
    for (let n = Math.min(SEARCH_LIMITS.memberWords, terms.length - i); byKey.size && n >= 1; n--) {
      const found = byKey.get(folded.slice(i, i + n).join(' '));
      if (found) { used = n; alternatives = [...found.values()]; break; }
    }
    out.push({ words: terms.slice(i, i + used), alternatives });
    i += used;
  }
  return out;
}

/**
 * The FTS5 string that also accepts the words that mean the same, or null when no word has any. Everything in it is a
 * quoted word or phrase made of letters and digits; the typed words keep the rule ftsQuery() gives them.
 */
export function expandedQuery(terms: string[], parts: Segment[]): string | null {
  if (!parts.some((p) => p.alternatives.length)) return null;
  const typed = ftsQuery(terms).split(' ');
  let at = 0;
  return parts.map((p) => {
    const own = typed.slice(at, (at += p.words.length)).join(' AND ');
    if (!p.alternatives.length) return own;
    const others = p.alternatives.map((words) => {
      const phrase = words.join(' ').replace(/"/g, '');
      return `"${phrase}"${words[words.length - 1].length >= 4 ? ' *' : ''}`;
    });
    return `((${own}) OR ${others.join(' OR ')})`;
  }).join(' AND ');
}

/** Every word to highlight: what was typed, then what means the same. */
export const highlightWords = (terms: string[], parts: Segment[]): string[] => [...new Set([...terms, ...parts.flatMap((p) => p.alternatives.flat())])];

/** For the pages matched in memory: does every part, as typed or as something that means it, occur among these words? */
export function pageMatches(terms: string[], parts: Segment[], words: string[]): boolean {
  const rules = matchRules(terms);
  const has = (t: string, prefix: boolean) => words.some((w) => (prefix ? w.startsWith(t) : w === t));
  let at = 0;
  return parts.every((p) => {
    const own = rules.slice(at, (at += p.words.length));
    return own.every((r) => has(r.t, r.prefix)) || p.alternatives.some((alt) => alt.every((w) => has(fold(w), false)));
  });
}

// ---------- typing mistakes ----------

export const FIXABLE_MIN = 4;
export const FIXABLE_MAX = 30;
/** How many wrong letters a word of this length may have. */
export const allowedEdits = (length: number): number => (length >= 8 ? 2 : 1);
/** Words with digits are never "corrected": a year or a number is what it is. */
export const fixable = (word: string): boolean => word.length >= FIXABLE_MIN && word.length <= FIXABLE_MAX && !/\p{N}/u.test(word);

/** One bit per letter (by code, 32 bits): words within k edits differ in at most k bits each way. */
export function letterMask(word: string): number {
  let mask = 0;
  for (let i = 0; i < word.length; i++) mask |= 1 << (word.charCodeAt(i) & 31);
  return mask;
}
export function bitsOver(n: number, limit: number): boolean {
  let left = n >>> 0;
  for (let i = 0; i <= limit; i++) { if (!left) return false; left &= left - 1; }
  return true;
}

/** Edits (a letter added, dropped, changed, or two swapped) between two words, or max + 1. Only a band of max is filled. */
export function editDistance(a: string, b: string, max: number): number {
  const n = a.length, m = b.length;
  if (Math.abs(n - m) > max) return max + 1;
  const big = max + 1;
  let two: number[] = [], prev: number[] = [], row: number[] = [];
  for (let j = 0; j <= m; j++) prev[j] = j <= max ? j : big;
  for (let i = 1; i <= n; i++) {
    row = new Array<number>(m + 1).fill(big);
    if (i <= max) row[0] = i;
    let best = row[0];
    for (let j = Math.max(1, i - max); j <= Math.min(m, i + max); j++) {
      let d = Math.min(prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), prev[j] + 1, row[j - 1] + 1);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, two[j - 2] + 1);
      row[j] = d;
      if (d < best) best = d;
    }
    if (best > max) return big;
    two = prev;
    prev = row;
  }
  return Math.min(prev[m], big);
}

// ---------- searches that found nothing ----------

/**
 * The only thing that may be kept of a search that found nothing: its words, or null when it looks like an email
 * address, a phone or other long number or a web address, or is longer than 60 characters or 6 words.
 */
export function missWords(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length > 200) return null;
  const text = nfkc(raw);
  if (/@|:\/\/|\bwww\b|\bhttps?\b/iu.test(text)) return null;
  // A dot with no space between letters or digits and then two or more letters: example.org, name.surname
  if (/[\p{L}\p{N}-]\.[\p{L}]{2,}/u.test(text)) return null;
  if ((text.match(/\p{N}/gu)?.length ?? 0) >= 5) return null;
  const words = wordsIn(text);
  const value = words.join(' ');
  if (!words.length || words.length > SEARCH_LIMITS.missWords || value.length > SEARCH_LIMITS.missChars) return null;
  return parseQuery(value).ok ? value : null;
}

/** A visitor's browser that says it is a crawler or a script that reads pages. */
export const isCrawler = (userAgent: string | null | undefined): boolean => /bot\b|bot\/|crawl|spider|slurp|headless|preview|facebookexternalhit/i.test((userAgent ?? '').slice(0, 400));
