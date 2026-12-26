// Preferred wording (issue #260): finds the listed words in a draft. It only finds: nothing here changes text by itself.
// Pure, used in the browser. Whole words only; never inside links, addresses, code, quotations or the names of people
// and churches; when in doubt a word is left out. One pass over the words of the text, so long stories stay quick.
import type { Pair } from './style-guide';

export interface Match { start: number; end: number; found: string; write: string; why: string; instead: string }

const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const IN_WORD = /[\p{L}\p{M}\p{N}_]/u;
const first = (v: string) => v.match(/[\p{L}\p{M}\p{N}]+/u)?.[0].toLowerCase() ?? '';
const capital = (v: string) => v.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
const isCapital = (v: string) => /^\p{Lu}/u.test(v);

/** True for every character that must be left alone. */
function protectedMask(text: string, markdown: boolean): Uint8Array {
  const mask = new Uint8Array(text.length);
  const hide = (from: number, to: number) => { mask.fill(1, from, to); };
  // Addresses: any unbroken run that looks like one.
  for (const m of text.matchAll(/\S+/g)) if (/:\/\/|www\.|@|\p{L}\.(?:org|com|net|edu|info)\b|^\/\S/iu.test(m[0])) hide(m.index, m.index + m[0].length);
  // Quotations: from an opening mark to its partner, or to the end of the paragraph when there is none.
  const CLOSE: Record<string, string> = { '“': '”', '"': '"', '«': '»', '‘': '’' };
  let open = '', from = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (open && (i === text.length || (c === '\n' && /^[ \t]*\n/.test(text.slice(i + 1, i + 80))))) { hide(from, i); open = ''; }
    else if (open) { if (c === open && !(open === '’' && IN_WORD.test(text[i + 1] ?? ''))) { hide(from, i + 1); open = ''; } }
    else if (c !== undefined && CLOSE[c]) { open = CLOSE[c]; from = i; }
  }
  if (!markdown) return mask;
  // Line by line: quoted lines (and what runs on from them), and code.
  let at = 0, fence = false, quoted = false;
  for (const line of text.split('\n')) {
    const fenced = /^\s{0,3}(```|~~~)/.test(line);
    quoted = !!line.trim() && (quoted || /^\s{0,3}>/.test(line));
    if (fence || fenced || quoted || /^(?: {4}|\t)/.test(line)) hide(at, at + line.length);
    if (fenced) fence = !fence;
    at += line.length + 1;
  }
  // Inline code, {{photo}} lines, <addresses>, and whole links: [words](address) and [words][name].
  const to = (mark: string, i: number) => { const n = text.indexOf(mark, i); return n < 0 ? text.length : n + mark.length; };
  let tick = -1;
  const brackets: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n' && text[i + 1] === '\n') { if (tick >= 0) hide(tick, i); tick = -1; brackets.length = 0; }
    else if (c === '`') { if (tick < 0) tick = i; else { hide(tick, i + 1); tick = -1; } }
    else if (c === '{' && text[i + 1] === '{') { const end = to('}}', i); hide(i, end); i = end - 1; }
    else if (c === '<') { const m = /^<[^<>\n]{0,500}>/.exec(text.slice(i, i + 502)); if (m) { hide(i, i + m[0].length); i += m[0].length - 1; } }
    else if (c === '[') brackets.push(i);
    else if (c === ']') {
      const begin = brackets.pop();
      if (begin === undefined || (text[i + 1] !== '(' && text[i + 1] !== '[' && text[i + 1] !== ':')) continue;
      // An address ends at its bracket; a line that never closes is left alone to its end.
      const mark = text[i + 1] === '(' ? ')' : text[i + 1] === '[' ? ']' : '';
      const rest = text.slice(i + 2, i + 2100), line = rest.indexOf('\n'), found = mark ? rest.indexOf(mark) : -1;
      const end = found >= 0 && (line < 0 || found < line) ? i + 3 + found : line < 0 ? i + 2 + rest.length : i + 2 + line;
      hide(begin, end);
      i = end - 1;
    }
  }
  if (tick >= 0) hide(tick, text.length);
  return mask;
}

/** Where `phrase` stands as whole words from `start`, or -1. A gap between its words may be any run of space on one paragraph. */
function phraseEnd(text: string, start: number, phrase: string, exact: boolean): number {
  let at = start;
  for (const [i, word] of phrase.split(/\s+/).entries()) {
    if (i) { const gap = /(?:[^\S\n]+(?:\n[^\S\n]*)?|\n[^\S\n]*)/y; gap.lastIndex = at; const m = gap.exec(text); if (!m) return -1; at += m[0].length; }
    const got = text.slice(at, at + word.length);
    if (exact ? got !== word : got.toLowerCase() !== word.toLowerCase()) return -1;
    at += word.length;
  }
  const before = text[start - 1] ?? '', after = text[at] ?? '';
  // A letter joined by a hyphen or an apostrophe makes another word; a possessive "’s" does not.
  if (IN_WORD.test(before) || (/['’-]/.test(before) && IN_WORD.test(text[start - 2] ?? ''))) return -1;
  if (IN_WORD.test(after) || (after === '-' && IN_WORD.test(text[at + 1] ?? ''))) return -1;
  if (/['’]/.test(after) && IN_WORD.test(text[at + 1] ?? '') && !(/s/i.test(text[at + 1]) && !IN_WORD.test(text[at + 2] ?? ''))) return -1;
  return at;
}

const index = <T>(list: T[], of: (v: T) => string) => {
  const map = new Map<string, T[]>();
  for (const v of list) { const key = of(v); if (key) map.set(key, [...(map.get(key) ?? []), v]); }
  return map;
};

/**
 * The words of `text` the list would write differently. A term written all in small letters is found however it is
 * capitalised, except where it looks like part of a name; a term with a capital is found only as written.
 */
export function findWording(text: string, pairs: Pair[], names: string[] = [], markdown = false): Match[] {
  if (!pairs.length || !text) return [];
  const mask = protectedMask(text, markdown);
  const byName = index(names.map((n) => n.trim()).filter(Boolean), first);
  const byWord = index([...pairs].sort((a, b) => b.instead.length - a.instead.length), (p) => first(p.instead));
  const words = [...text.matchAll(WORD)];
  for (const m of words) {
    for (const name of byName.get(m[0].toLowerCase()) ?? []) {
      const end = phraseEnd(text, m.index, name, false);
      if (end >= 0) mask.fill(1, m.index, end);
    }
  }
  const out: Match[] = [];
  let taken = 0;
  for (const [i, m] of words.entries()) {
    const start = m.index;
    if (start < taken) continue;
    for (const pair of byWord.get(m[0].toLowerCase()) ?? []) {
      const small = pair.instead === pair.instead.toLowerCase();
      const end = phraseEnd(text, start, pair.instead, !small);
      if (end < 0 || mask.subarray(start, end).includes(1)) continue;
      const found = text.slice(start, end);
      if (found === pair.write || (small && found === capital(pair.write))) continue;
      // The words already read as they should ("church family" for "church").
      const inside = pair.write.toLowerCase().indexOf(pair.instead.toLowerCase());
      if (inside >= 0 && text.slice(start - inside, start - inside + pair.write.length).toLowerCase() === pair.write.toLowerCase() && pair.write.length > found.length) continue;
      if (small && isCapital(found)) {
        // Capitalised beside another capital, in the same sentence: most likely a name ("Young Adults", "Grace Church").
        const next = words[i + found.split(/\s+/).length], prev = words[i - 1];
        const beside = (other: RegExpMatchArray | undefined, gap: string) => !!other && /^[ \t]+$/.test(gap) && isCapital(other[0]);
        if (beside(next, next ? text.slice(end, next.index) : '') || beside(prev, prev ? text.slice(prev.index! + prev[0].length, start) : '')) continue;
      }
      out.push({ start, end, found, write: small && isCapital(found) ? capital(pair.write) : pair.write, why: pair.why, instead: pair.instead });
      taken = end;
      break;
    }
  }
  return out;
}

/** May this word be put into Markdown as it stands, without the site reading it as anything but words? */
export function inertInMarkdown(text: string, start: number, write: string): boolean {
  if (/[\\`*_[\]<>#&~|{}]|:\/\/|www\./i.test(write)) return false;
  const lineStart = /^\s*$/.test(text.slice(text.lastIndexOf('\n', start - 1) + 1, start));
  return !(lineStart && /^\s*(?:[-+=]|\d{1,9}[.)])/.test(write));
}
